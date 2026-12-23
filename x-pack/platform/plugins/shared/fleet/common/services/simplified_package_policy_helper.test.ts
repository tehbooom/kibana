/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { NewPackagePolicy, NewPackagePolicyInput, PackageInfo } from '../../server/types';
import type { NewPackagePolicyInputStream } from '../types/models/package_policy';
import { PackagePolicyValidationError } from '../errors';
import type { AgentlessPolicy } from '../types/models/agentless_policy';

import nginxPackageInfo from '../../server/services/package_policies/fixtures/package_info/nginx_1.5.0.json';
import agentlessHelloWorldPackageInfo from '../../server/services/package_policies/fixtures/package_info/agentless_hello_world_0.5.0.json';

import {
  simplifiedPackagePolicytoNewPackagePolicy,
  packagePolicyToSimplifiedPackagePolicy,
  preserveInputConfig,
  generateInputId,
  toNewAgentlessPolicy,
  agentlessPolicyToPackagePolicy,
} from './simplified_package_policy_helper';

jest.mock('./cloud_connectors', () => ({
  ...jest.requireActual('./cloud_connectors'),
  detectTargetCsp: jest.fn(() => undefined),
}));

/**
 * Minimal multi-template package fixture covering both shapes of the
 * deployment-mode annotation that drove https://github.com/elastic/kibana/issues/268930:
 *
 * - `otel`: a normal template with no `deployment_modes` annotation. Implicitly
 *   allowed in both default and agentless modes.
 * - `apache-agentless`: a template marked agentless-only at the template level
 *   (`deployment_modes.default.enabled = false`). Its `aws/s3` input is also
 *   annotated `deployment_modes: ['agentless']` for good measure.
 * - `mixed`: a template with no template-level annotation but a per-input
 *   annotation: `httpjson` is unannotated (allowed everywhere), `cel` is
 *   annotated `deployment_modes: ['agentless']`.
 */
const multiTemplatePkgInfo = {
  name: 'good_v3',
  title: 'Good v3',
  version: '1.0.0',
  description: 'Test package with multiple policy templates',
  type: 'integration',
  format_version: '3.0.0',
  owner: { github: 'elastic/fleet' },
  policy_templates: [
    {
      name: 'otel',
      title: 'OTel template',
      description: 'Default-allowed template',
      inputs: [{ type: 'otelcol', title: 'OTel collector', description: '' }],
      multiple: true,
    },
    {
      name: 'apache-agentless',
      title: 'Apache agentless template',
      description: 'Agentless-only template',
      deployment_modes: {
        agentless: { enabled: true },
        default: { enabled: false },
      },
      inputs: [
        {
          type: 'aws/s3',
          title: 'AWS S3',
          description: '',
          deployment_modes: ['agentless'],
        },
      ],
      multiple: false,
    },
    {
      name: 'mixed',
      title: 'Mixed template',
      description: 'Template with default-allowed and agentless-only inputs',
      inputs: [
        { type: 'httpjson', title: 'HTTP JSON', description: '' },
        {
          type: 'cel',
          title: 'CEL',
          description: '',
          deployment_modes: ['agentless'],
        },
      ],
      multiple: true,
    },
  ],
  data_streams: [
    {
      type: 'logs',
      dataset: 'good_v3.otel_logs',
      title: 'OTel logs',
      release: 'ga',
      package: 'good_v3',
      ingest_pipeline: 'default',
      path: 'otel_logs',
      streams: [
        {
          input: 'otelcol',
          title: 'OTel logs stream',
          description: '',
          vars: [],
          template_path: '',
        },
      ],
    },
    {
      type: 'logs',
      dataset: 'good_v3.s3_logs',
      title: 'S3 logs',
      release: 'ga',
      package: 'good_v3',
      ingest_pipeline: 'default',
      path: 's3_logs',
      streams: [
        {
          input: 'aws/s3',
          title: 'S3 logs stream',
          description: '',
          vars: [],
          template_path: '',
        },
      ],
    },
    {
      type: 'logs',
      dataset: 'good_v3.cel_logs',
      title: 'CEL logs',
      release: 'ga',
      package: 'good_v3',
      ingest_pipeline: 'default',
      path: 'cel_logs',
      streams: [
        {
          input: 'cel',
          title: 'CEL logs stream',
          description: '',
          vars: [],
          template_path: '',
        },
      ],
    },
  ],
  latestVersion: '1.0.0',
  keepPoliciesUpToDate: false,
  status: 'not_installed',
} as unknown as PackageInfo;

function getEnabledInputsAndStreams(newPackagePolicy: NewPackagePolicy) {
  return newPackagePolicy.inputs
    .filter((input) => input.enabled)
    .reduce(
      (acc, input) => {
        const inputId = generateInputId(input);

        acc[inputId] = input.streams
          .filter((stream) => stream.enabled)
          .map((stream) => stream.data_stream.dataset);

        return acc;
      },
      {} as Record<string, string[]>
    );
}

describe('generateInputId', () => {
  it('should use name instead of type when name is present', () => {
    expect(
      generateInputId({
        type: 'otelcol',
        name: 'filelog_otel',
        policy_template: 'nginx',
        enabled: true,
        streams: [],
      })
    ).toBe('nginx-filelog_otel');
  });

  it('should fall back to type when name is not present', () => {
    expect(
      generateInputId({
        type: 'logfile',
        policy_template: 'nginx',
        enabled: true,
        streams: [],
      })
    ).toBe('nginx-logfile');
  });

  it('should use name without policy_template prefix when policy_template is not stored on the input (single-template packages)', () => {
    expect(
      generateInputId({
        type: 'otelcol',
        name: 'filelog_otel',
        enabled: true,
        streams: [],
      })
    ).toBe('filelog_otel');
  });
});

describe('toPackagePolicy', () => {
  describe('With nginx package', () => {
    it('should work', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          supports_cloud_connector: undefined,
          cloud_connector_id: undefined,
          output_id: 'output123',
          description: 'Test description',
          inputs: {
            'nginx-logfile': {
              streams: {
                'nginx.error': {
                  vars: {
                    tags: ['test', 'nginx-error'],
                  },
                },
              },
            },
            'nginx-nginx/metrics': {},
          },
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(res).toMatchSnapshot();
    });

    it('should enable default inputs streams', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(getEnabledInputsAndStreams(res)).toEqual({
        'nginx-logfile': ['nginx.access', 'nginx.error'],
        'nginx-nginx/metrics': ['nginx.stubstatus'],
      });
    });

    it('should allow user to disable inputs', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          inputs: {
            'nginx-logfile': { enabled: false },
          },
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(getEnabledInputsAndStreams(res)).toEqual({
        'nginx-nginx/metrics': ['nginx.stubstatus'],
      });
    });

    it('should allow user to disable streams', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          inputs: {
            'nginx-logfile': {
              streams: {
                'nginx.error': { enabled: false },
              },
            },
          },
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(getEnabledInputsAndStreams(res)).toEqual({
        'nginx-logfile': ['nginx.access'],
        'nginx-nginx/metrics': ['nginx.stubstatus'],
      });
    });

    it('should pass stream-level var_group_selections to the stream', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          inputs: {
            'nginx-logfile': {
              streams: {
                'nginx.error': { var_group_selections: { log_source: 'file' } },
              },
            },
          },
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      const logfile = res.inputs.find((input) => input.type === 'logfile')!;
      const errorStream = logfile.streams.find((s) => s.data_stream.dataset === 'nginx.error')!;
      const accessStream = logfile.streams.find((s) => s.data_stream.dataset === 'nginx.access')!;
      expect(errorStream.var_group_selections).toEqual({ log_source: 'file' });
      expect(accessStream.var_group_selections).toBeUndefined();
    });

    it('should to pass experimental_data_stream_features', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
        },
        nginxPackageInfo as unknown as PackageInfo,
        {
          experimental_data_stream_features: [
            {
              data_stream: 'logs-nginx.access',
              features: {
                synthetic_source: true,
                tsdb: false,
                doc_value_only_numeric: false,
                doc_value_only_other: false,
              },
            },
          ],
        }
      );

      expect(res.package?.experimental_data_stream_features).toEqual([
        {
          data_stream: 'logs-nginx.access',
          features: {
            synthetic_source: true,
            tsdb: false,
            doc_value_only_numeric: false,
            doc_value_only_other: false,
          },
        },
      ]);
    });

    it('should to pass additional_datastreams_permissions', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          additional_datastreams_permissions: ['logs-test-123'],
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(res.additional_datastreams_permissions).toEqual(['logs-test-123']);
    });

    it('should preserve var_group_selections when creating package policy', () => {
      const varGroupSelections = { auth_method: 'api_key' };
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          var_group_selections: varGroupSelections,
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(res.var_group_selections).toEqual(varGroupSelections);
    });

    it('should include var_group_selections when converting back to simplified policy', () => {
      const varGroupSelections = { auth_method: 'api_key' };
      const packagePolicy = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_id: 'policy123',
          policy_ids: ['policy123'],
          description: 'Test description',
          var_group_selections: varGroupSelections,
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      const simplified = packagePolicyToSimplifiedPackagePolicy(packagePolicy as any);

      expect((simplified as any).var_group_selections).toEqual(varGroupSelections);
    });
  });

  describe('With stream-level var_group_selections (aws_mq)', () => {
    // Mirrors the aws_mq@2.3.0 log-group selector: stream-level var_group
    // `log_group_source`, required, options Log Group ARN / Name / Name Prefix.
    const awsMqPackageInfo: PackageInfo = {
      name: 'aws_mq',
      type: 'integration',
      title: 'Amazon MQ',
      version: '2.3.0',
      description: 'Test package with stream-level var_groups',
      format_version: '3.6.0',
      owner: { github: 'elastic/integrations' },
      assets: {} as any,
      data_streams: [
        {
          dataset: 'aws_mq.activemq_general_logs',
          type: 'logs',
          streams: [
            {
              input: 'aws-cloudwatch',
              title: 'ActiveMQ general logs',
              enabled: true,
              vars: [
                { name: 'log_group_arn', type: 'text', title: 'Log Group ARN' },
                { name: 'log_group_name', type: 'text', title: 'Log Group Name' },
                {
                  name: 'log_group_name_prefix',
                  type: 'text',
                  title: 'Log Group Name Prefix',
                },
                { name: 'region_name', type: 'text', title: 'Region Name' },
              ],
              var_groups: [
                {
                  name: 'log_group_source',
                  required: true,
                  title: 'Log group',
                  selector_title: 'Identify the log group by',
                  options: [
                    { name: 'log_group_arn', title: 'Log Group ARN', vars: ['log_group_arn'] },
                    {
                      name: 'log_group_name',
                      title: 'Log Group Name',
                      vars: ['log_group_name', 'region_name'],
                    },
                    {
                      name: 'log_group_name_prefix',
                      title: 'Log Group Name Prefix',
                      vars: ['log_group_name_prefix', 'region_name'],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      policy_templates: [
        {
          name: 'aws_mq',
          title: 'Amazon MQ',
          inputs: [{ type: 'aws-cloudwatch', title: 'AWS CloudWatch', vars: [] }],
        },
      ],
    } as unknown as PackageInfo;

    it('should preserve stream-level var_group_selections when creating package policy', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'aws-mq-1',
          namespace: 'default',
          policy_ids: ['policy-1'],
          description: 'Test description',
          inputs: {
            'aws_mq-aws-cloudwatch': {
              enabled: true,
              streams: {
                'aws_mq.activemq_general_logs': {
                  enabled: true,
                  vars: { log_group_name: 'my-group', region_name: 'us-east-1' },
                  var_group_selections: { log_group_source: 'log_group_name' },
                },
              },
            },
          },
        },
        awsMqPackageInfo
      );

      expect(res.inputs[0].streams[0].var_group_selections).toEqual({
        log_group_source: 'log_group_name',
      });
      expect(res.inputs[0].streams[0].vars?.log_group_name?.value).toBe('my-group');
      expect(res.inputs[0].streams[0].vars?.region_name?.value).toBe('us-east-1');
    });

    it('should include stream-level var_group_selections when converting back to simplified policy', () => {
      const packagePolicy = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'aws-mq-1',
          namespace: 'default',
          policy_ids: ['policy-1'],
          description: 'Test description',
          inputs: {
            'aws_mq-aws-cloudwatch': {
              enabled: true,
              streams: {
                'aws_mq.activemq_general_logs': {
                  enabled: true,
                  vars: { log_group_name: 'my-group', region_name: 'us-east-1' },
                  var_group_selections: { log_group_source: 'log_group_name' },
                },
              },
            },
          },
        },
        awsMqPackageInfo
      );

      const simplified = packagePolicyToSimplifiedPackagePolicy(packagePolicy as any);

      expect(
        (simplified as any).inputs['aws_mq-aws-cloudwatch'].streams['aws_mq.activemq_general_logs']
          .var_group_selections
      ).toEqual({ log_group_source: 'log_group_name' });
    });
  });

  describe('With input-only package', () => {
    const inputPkgInfo: PackageInfo = {
      name: 'log',
      type: 'input',
      title: 'Custom logs',
      version: '2.4.0',
      description: 'Collect custom logs with Elastic Agent.',
      format_version: '3.1.5',
      owner: { github: '' },
      assets: {} as any,
      data_streams: [],
      policy_templates: [
        {
          name: 'logs',
          type: 'logs',
          title: 'Custom log file',
          description: 'Collect logs from custom files.',
          input: 'logfile',
          template_path: 'input.yml.hbs',
          vars: [],
        },
      ],
      latestVersion: '2.4.0',
      keepPoliciesUpToDate: false,
      status: 'not_installed',
    };

    it('should accept data_stream.type via simplified API for input packages', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'log-1',
          namespace: 'default',
          policy_ids: ['policy123'],
          inputs: {
            'logs-logfile': {
              streams: {
                'log.logs': {
                  vars: {
                    'data_stream.type': 'metrics',
                  },
                },
              },
            },
          },
        },
        inputPkgInfo
      );

      const streamVars = res.inputs[0].streams[0].vars;
      expect(streamVars?.['data_stream.type']?.value).toEqual('metrics');
      expect(res.inputs[0].streams[0].data_stream.type).toEqual('metrics');
    });

    it('should reject data_stream.type via simplified API when dynamic_signal_types is true', () => {
      const dynamicPkgInfo: PackageInfo = {
        ...inputPkgInfo,
        policy_templates: [
          {
            name: 'otel',
            title: 'OTel',
            description: 'OTel input',
            input: 'otelcol',
            template_path: 'input.yml.hbs',
            vars: [],
            dynamic_signal_types: true,
          } as any,
        ],
      };

      expect(() =>
        simplifiedPackagePolicytoNewPackagePolicy(
          {
            name: 'otel-1',
            namespace: 'default',
            policy_ids: ['policy123'],
            inputs: {
              'otel-otelcol': {
                streams: {
                  'log.otel': {
                    vars: {
                      'data_stream.type': 'metrics',
                    },
                  },
                },
              },
            },
          },
          dynamicPkgInfo
        )
      ).toThrow(PackagePolicyValidationError);
    });
  });

  /**
   * Regression tests for https://github.com/elastic/kibana/issues/268930.
   *
   * When a multi-policy-template package is used with the simplified API and
   * the resulting policy targets the default deployment mode, inputs that the
   * package spec marks as not allowed in default mode (either via a
   * template-level `deployment_modes.default.enabled = false` flag or a
   * per-input `deployment_modes: ['agentless']` annotation) must come out as
   * `enabled: false` so that `validateDeploymentModesForInputs` does not
   * reject the policy with a 400.
   *
   * Agentless mode is intentionally not subject to this filtering: that flow
   * already routes through an explicit `policy_template` and would not benefit.
   */
  describe('default-mode filtering for multi-template packages', () => {
    it('disables inputs from agentless-only templates when no inputs are listed', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'good-v3-defaults',
          namespace: 'default',
          policy_ids: ['policy123'],
        },
        multiTemplatePkgInfo
      );

      const apacheInput = res.inputs.find((input) => input.policy_template === 'apache-agentless');
      expect(apacheInput).toBeDefined();
      expect(apacheInput?.enabled).toBe(false);
    });

    it('disables agentless-only inputs inside otherwise default-allowed templates', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'good-v3-defaults',
          namespace: 'default',
          policy_ids: ['policy123'],
        },
        multiTemplatePkgInfo
      );

      const celInput = res.inputs.find(
        (input) => input.policy_template === 'mixed' && input.type === 'cel'
      );
      const httpjsonInput = res.inputs.find(
        (input) => input.policy_template === 'mixed' && input.type === 'httpjson'
      );

      expect(celInput?.enabled).toBe(false);
      expect(httpjsonInput?.enabled).toBe(true);
    });

    it('keeps inputs without deployment_modes annotations enabled in default mode', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'good-v3-defaults',
          namespace: 'default',
          policy_ids: ['policy123'],
        },
        multiTemplatePkgInfo
      );

      const otelInput = res.inputs.find((input) => input.policy_template === 'otel');
      expect(otelInput?.enabled).toBe(true);
    });

    it('disables streams of inputs filtered out by default-mode policy', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'good-v3-defaults',
          namespace: 'default',
          policy_ids: ['policy123'],
        },
        multiTemplatePkgInfo
      );

      const apacheInput = res.inputs.find((input) => input.policy_template === 'apache-agentless');
      expect(apacheInput?.streams.length).toBeGreaterThan(0);
      expect(apacheInput?.streams.every((stream) => stream.enabled === false)).toBe(true);
    });

    it('does not affect agentless policies (symmetric behavior intentionally omitted)', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'good-v3-agentless',
          namespace: 'default',
          policy_ids: ['policy123'],
          supports_agentless: true,
        },
        multiTemplatePkgInfo
      );

      const apacheInput = res.inputs.find((input) => input.policy_template === 'apache-agentless');
      const celInput = res.inputs.find(
        (input) => input.policy_template === 'mixed' && input.type === 'cel'
      );
      expect(apacheInput?.enabled).toBe(true);
      expect(celInput?.enabled).toBe(true);
    });

    it('is a no-op for packages without deployment_modes annotations', () => {
      const res = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'nginx-1',
          namespace: 'default',
          policy_ids: ['policy123'],
        },
        nginxPackageInfo as unknown as PackageInfo
      );

      expect(getEnabledInputsAndStreams(res)).toEqual({
        'nginx-logfile': ['nginx.access', 'nginx.error'],
        'nginx-nginx/metrics': ['nginx.stubstatus'],
      });
    });
  });
});

describe('toNewAgentlessPolicy', () => {
  const { detectTargetCsp } = jest.requireMock('./cloud_connectors');

  type AgentlessPolicyInput = NewPackagePolicy & {
    force?: boolean;
    create_dataset_templates?: boolean;
  };

  const createPackagePolicy = (
    overrides: Partial<AgentlessPolicyInput> = {}
  ): AgentlessPolicyInput => ({
    name: 'my-agentless-policy',
    namespace: 'default',
    description: 'a description',
    enabled: true,
    policy_ids: ['agent-policy-1'],
    package: { name: 'cspm', title: 'CSPM', version: '1.0.0' },
    inputs: [],
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    detectTargetCsp.mockReturnValue(undefined);
  });

  it('maps the allowlisted fields and strips the disallowed ones', () => {
    const result = toNewAgentlessPolicy(
      createPackagePolicy({
        global_data_tags: [{ name: 'team', value: 'fleet' }],
        additional_datastreams_permissions: ['logs-*'],
        force: true,
        create_dataset_templates: false,
      })
    );

    expect(result).toEqual({
      name: 'my-agentless-policy',
      namespace: 'default',
      description: 'a description',
      global_data_tags: [{ name: 'team', value: 'fleet' }],
      additional_datastreams_permissions: ['logs-*'],
      force: true,
      create_dataset_templates: false,
      package: { name: 'cspm', version: '1.0.0' },
      id: undefined,
      inputs: {},
      vars: undefined,
    });
  });

  it('disables inputs that are blocked in agentless mode', () => {
    // 'logfile' is in AGENTLESS_DISABLED_INPUTS — should be forced to enabled=false
    const result = toNewAgentlessPolicy(
      createPackagePolicy({
        inputs: [{ type: 'logfile', enabled: true, streams: [], vars: undefined }],
      })
    );

    expect(result.inputs).toMatchObject({ logfile: { enabled: false } });
  });

  it('strips package.title', () => {
    const result = toNewAgentlessPolicy(createPackagePolicy());

    expect(result.package).toEqual({ name: 'cspm', version: '1.0.0' });
    expect(result.package).not.toHaveProperty('title');
  });

  it('stringifies the id when present', () => {
    const result = toNewAgentlessPolicy(createPackagePolicy({ id: 123 as unknown as string }));

    expect(result.id).toBe('123');
  });

  it('does not forward fields that are not part of the agentless contract', () => {
    const result = toNewAgentlessPolicy(
      createPackagePolicy({
        policy_id: 'agent-policy-1',
        policy_ids: ['agent-policy-1'],
        supports_agentless: true,
        output_id: 'output-1',
        condition: 'true',
        supports_cloud_connector: false,
        cloud_connector_id: 'cc-1',
        cloud_connector_name: 'cc-name',
      })
    );

    expect(result).not.toHaveProperty('policy_id');
    expect(result).not.toHaveProperty('policy_ids');
    expect(result).not.toHaveProperty('supports_agentless');
    expect(result).not.toHaveProperty('output_id');
    expect(result).not.toHaveProperty('condition');
    expect(result).not.toHaveProperty('enabled');
    expect(result).not.toHaveProperty('supports_cloud_connector');
    expect(result).not.toHaveProperty('cloud_connector_id');
    expect(result).not.toHaveProperty('cloud_connector_name');
    // supports_cloud_connector is false → no nested cloud_connector
    expect(result).not.toHaveProperty('cloud_connector');
  });

  it('drops unknown/new fields not in the allowlist (leak-proof contract)', () => {
    // These fields exist on NewPackagePolicy (or could be added in the future) and
    // are NOT part of the agentless contract. A blocklist would silently forward
    // them; the pick allowlist must drop them.
    const result = toNewAgentlessPolicy(
      createPackagePolicy({
        is_managed: true,
        overrides: { inputs: { 'some-input': { enabled: false } } },
        elasticsearch: { privileges: { cluster: ['monitor'] } },
        var_group_selections: { group: 'selection' },
      })
    );

    expect(result).not.toHaveProperty('is_managed');
    expect(result).not.toHaveProperty('overrides');
    expect(result).not.toHaveProperty('elasticsearch');
  });

  describe('cloud_connector', () => {
    it('reuses an existing connector when cloud_connector_id is set', () => {
      const result = toNewAgentlessPolicy(
        createPackagePolicy({
          supports_cloud_connector: true,
          cloud_connector_id: 'cc-123',
          cloud_connector_name: 'ignored-when-id-present',
        })
      );

      expect(result.cloud_connector).toEqual({
        enabled: true,
        cloud_connector_id: 'cc-123',
      });
    });

    it('creates a new connector with name when no cloud_connector_id', () => {
      const result = toNewAgentlessPolicy(
        createPackagePolicy({
          supports_cloud_connector: true,
          cloud_connector_name: 'new-connector',
        })
      );

      expect(result.cloud_connector).toEqual({
        enabled: true,
        name: 'new-connector',
      });
    });

    it('injects target_csp when detected', () => {
      detectTargetCsp.mockReturnValue('aws');

      const result = toNewAgentlessPolicy(
        createPackagePolicy({
          supports_cloud_connector: true,
          cloud_connector_id: 'cc-123',
        })
      );

      expect(result.cloud_connector).toEqual({
        enabled: true,
        target_csp: 'aws',
        cloud_connector_id: 'cc-123',
      });
    });

    it('passes the policy and varGroups to detectTargetCsp', () => {
      const policy = createPackagePolicy();
      const varGroups = [
        { name: 'auth', title: 'Auth', selector_title: 'Select auth', options: [] },
      ];

      toNewAgentlessPolicy(policy, varGroups);

      expect(detectTargetCsp).toHaveBeenCalledWith(policy, varGroups);
    });
  });
});

describe('agentlessPolicyToPackagePolicy', () => {
  const baseAgentlessPolicy = (overrides: Partial<AgentlessPolicy> = {}): AgentlessPolicy =>
    ({
      id: 'agentless-1',
      name: 'my-agentless',
      namespace: 'default',
      description: 'a description',
      package: { name: 'agentless_hello_world', title: 'Agentless Hello World', version: '0.5.0' },
      inputs: {},
      created_at: '2026-06-30T00:00:00.000Z',
      created_by: 'elastic',
      updated_at: '2026-06-30T00:00:00.000Z',
      updated_by: 'elastic',
      ...overrides,
    }) as AgentlessPolicy;

  it('expands the agentless policy into the full package policy form shape', () => {
    const result = agentlessPolicyToPackagePolicy(
      baseAgentlessPolicy(),
      agentlessHelloWorldPackageInfo as unknown as PackageInfo
    );

    expect(result.id).toBe('agentless-1');
    expect(result.name).toBe('my-agentless');
    expect(result.namespace).toBe('default');
    expect(result.description).toBe('a description');
    expect(result.supports_agentless).toBe(true);
    // No user-managed agent policy is attached to an agentless deployment.
    expect(result.policy_ids).toEqual([]);
    // Inputs are expanded back to the array shape the form components expect.
    expect(Array.isArray(result.inputs)).toBe(true);
    expect(result.package).toEqual({
      name: 'agentless_hello_world',
      title: 'Agentless Hello World',
      version: '0.5.0',
    });
  });

  it('defaults the namespace when the policy has none', () => {
    const result = agentlessPolicyToPackagePolicy(
      baseAgentlessPolicy({ namespace: undefined }),
      agentlessHelloWorldPackageInfo as unknown as PackageInfo
    );

    expect(result.namespace).toBe('default');
  });

  it('preserves global_data_tags and additional_datastreams_permissions', () => {
    const result = agentlessPolicyToPackagePolicy(
      baseAgentlessPolicy({
        global_data_tags: [{ name: 'team', value: 'fleet' }],
        additional_datastreams_permissions: ['logs-test-123'],
      }),
      agentlessHelloWorldPackageInfo as unknown as PackageInfo
    );

    expect(result.global_data_tags).toEqual([{ name: 'team', value: 'fleet' }]);
    expect(result.additional_datastreams_permissions).toEqual(['logs-test-123']);
  });

  describe('cloud_connector', () => {
    it('maps an enabled connector to supports_cloud_connector + cloud_connector_id', () => {
      const result = agentlessPolicyToPackagePolicy(
        baseAgentlessPolicy({ cloud_connector: { enabled: true, cloud_connector_id: 'cc-1' } }),
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      expect(result.supports_cloud_connector).toBe(true);
      expect(result.cloud_connector_id).toBe('cc-1');
    });

    it('treats a null connector as disabled', () => {
      const result = agentlessPolicyToPackagePolicy(
        baseAgentlessPolicy({ cloud_connector: null }),
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      expect(result.supports_cloud_connector).toBe(false);
      expect(result.cloud_connector_id).toBeNull();
    });

    it('treats an absent connector as disabled', () => {
      const result = agentlessPolicyToPackagePolicy(
        baseAgentlessPolicy(),
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      expect(result.supports_cloud_connector).toBe(false);
    });
  });

  describe('multi-template packages', () => {
    const findInput = (
      packagePolicy: ReturnType<typeof agentlessPolicyToPackagePolicy>,
      policyTemplate: string,
      type: string
    ) =>
      packagePolicy.inputs.find(
        (input) => input.policy_template === policyTemplate && input.type === type
      );

    const multiTemplateAgentlessPolicy = (inputs: Record<string, { enabled?: boolean }>) =>
      baseAgentlessPolicy({
        package: { name: 'good_v3', title: 'Good v3', version: '1.0.0' },
        inputs,
      });

    it('derives the active template and keeps the full-inputs contract a no-op', () => {
      // Full GET payload: every input present, only the active template's input enabled.
      const result = agentlessPolicyToPackagePolicy(
        multiTemplateAgentlessPolicy({
          'apache-agentless-aws/s3': { enabled: true },
          'otel-otelcol': { enabled: false },
          'mixed-httpjson': { enabled: false },
          'mixed-cel': { enabled: false },
        }),
        multiTemplatePkgInfo
      );

      expect(findInput(result, 'apache-agentless', 'aws/s3')?.enabled).toBe(true);
      expect(findInput(result, 'otel', 'otelcol')?.enabled).toBe(false);
      expect(findInput(result, 'mixed', 'httpjson')?.enabled).toBe(false);
      expect(findInput(result, 'mixed', 'cel')?.enabled).toBe(false);
    });

    it('does not leak other templates default-enabled inputs on a partial-inputs response', () => {
      // Partial GET payload: only the active template's input is present. Other templates'
      // default-enabled inputs (otel-otelcol, mixed-httpjson) must not leak in as enabled.
      const result = agentlessPolicyToPackagePolicy(
        multiTemplateAgentlessPolicy({ 'apache-agentless-aws/s3': { enabled: true } }),
        multiTemplatePkgInfo
      );

      expect(findInput(result, 'apache-agentless', 'aws/s3')?.enabled).toBe(true);
      expect(findInput(result, 'otel', 'otelcol')?.enabled).toBe(false);
      expect(findInput(result, 'mixed', 'httpjson')?.enabled).toBe(false);
      expect(findInput(result, 'mixed', 'cel')?.enabled).toBe(false);
    });

    it('honors an explicit policyTemplate over the derived one', () => {
      const result = agentlessPolicyToPackagePolicy(
        multiTemplateAgentlessPolicy({ 'apache-agentless-aws/s3': { enabled: true } }),
        multiTemplatePkgInfo,
        { policyTemplate: 'otel' }
      );

      // Forcing `otel` keeps otel's default-enabled input on, even though the response's only
      // enabled input belongs to `apache-agentless` (which derivation would have selected,
      // disabling otel-otelcol instead).
      expect(findInput(result, 'otel', 'otelcol')?.enabled).toBe(true);
    });
  });

  describe('round trip with toNewAgentlessPolicy (load then save is a no-op)', () => {
    // Build a realistic simplified GET payload by running the create-side
    // converters first, so the fixture matches the actual wire format rather
    // than being hand-authored.
    // Shared simplified GET/create input for both the built GET payload and the expected PUT body,
    // so any divergence is produced by the converters under test, not by hand-authored drift.
    const simplifiedInputs = {
      'agentless_hello_world-cel': {
        streams: {
          'agentless_hello_world.generic': { vars: { url: 'https://custom.example.com' } },
        },
      },
    };

    const buildGetResponse = (): AgentlessPolicy => {
      const fullPackagePolicy = simplifiedPackagePolicytoNewPackagePolicy(
        {
          name: 'hello_world-1',
          namespace: 'default',
          policy_ids: [],
          supports_agentless: true,
          inputs: simplifiedInputs,
        },
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      const requestBody = toNewAgentlessPolicy(
        { ...fullPackagePolicy, id: 'agentless-1' },
        undefined,
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      return {
        id: 'agentless-1',
        name: requestBody.name,
        namespace: requestBody.namespace,
        description: requestBody.description,
        package: { ...requestBody.package, title: 'Agentless Hello World' },
        inputs: requestBody.inputs,
        vars: requestBody.vars,
        global_data_tags: requestBody.global_data_tags,
        cloud_connector: null,
        created_at: '2026-06-30T00:00:00.000Z',
        created_by: 'elastic',
        updated_at: '2026-06-30T00:00:00.000Z',
        updated_by: 'elastic',
      } as AgentlessPolicy;
    };

    it('round-trips the agentless-relevant fields unchanged', () => {
      const getResponse = buildGetResponse();

      // Same request body produced when the GET payload is mapped to the form
      // and immediately mapped back to a PUT body without edits.
      const expectedRequestBody = toNewAgentlessPolicy(
        {
          ...simplifiedPackagePolicytoNewPackagePolicy(
            {
              name: 'hello_world-1',
              namespace: 'default',
              policy_ids: [],
              supports_agentless: true,
              inputs: simplifiedInputs,
            },
            agentlessHelloWorldPackageInfo as unknown as PackageInfo
          ),
          id: 'agentless-1',
        },
        undefined,
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      const roundTripped = toNewAgentlessPolicy(
        agentlessPolicyToPackagePolicy(
          getResponse,
          agentlessHelloWorldPackageInfo as unknown as PackageInfo
        ),
        undefined,
        agentlessHelloWorldPackageInfo as unknown as PackageInfo
      );

      expect(roundTripped.inputs).toEqual(expectedRequestBody.inputs);
      expect(roundTripped.vars).toEqual(expectedRequestBody.vars);
      expect(roundTripped.name).toBe(expectedRequestBody.name);
      expect(roundTripped.namespace).toBe(expectedRequestBody.namespace);
      expect(roundTripped.package).toEqual(expectedRequestBody.package);
      expect(roundTripped.id).toBe('agentless-1');
    });
  });
});

describe('preserveInputConfig', () => {
  const makeStream = (
    dataset: string,
    overrides: Partial<NewPackagePolicyInputStream> = {}
  ): NewPackagePolicyInputStream => ({
    enabled: true,
    data_stream: { type: 'logs', dataset },
    ...overrides,
  });

  const makeInput = (overrides: Partial<NewPackagePolicyInput> = {}): NewPackagePolicyInput => ({
    policy_template: 'osquery_manager',
    type: 'osquery',
    enabled: true,
    streams: [makeStream('osquery_manager.result')],
    ...overrides,
  });

  it('preserves input-level and stream-level config on matching inputs and streams', () => {
    const existingInputs = [
      makeInput({
        config: { osquery: { value: { packs: { p1: { queries: {} } } } } },
        streams: [
          makeStream('osquery_manager.result', {
            config: { extra: { value: { foo: 'bar' } } },
          }),
        ],
      }),
    ];
    const newInputs = [
      makeInput({
        vars: { interval: { value: '120s', type: 'text' } },
        streams: [
          makeStream('osquery_manager.result', {
            vars: { limit: { value: 50, type: 'integer' } },
          }),
        ],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({ osquery: { value: { packs: { p1: { queries: {} } } } } });
    expect(result[0].vars).toEqual({ interval: { value: '120s', type: 'text' } });
    expect(result[0].streams[0].config).toEqual({ extra: { value: { foo: 'bar' } } });
    expect(result[0].streams[0].vars).toEqual({ limit: { value: 50, type: 'integer' } });
  });

  it('deep-clones preserved input and stream config so mutating output does not mutate existing inputs', () => {
    const existingConfig = { osquery: { value: { packs: { p1: { queries: { q1: 'a' } } } } } };
    const existingStreamConfig = { extra: { value: { nested: { key: 'orig' } } } };
    const existingInputs = [
      makeInput({
        config: existingConfig,
        streams: [makeStream('osquery_manager.result', { config: existingStreamConfig })],
      }),
    ];
    const newInputs = [makeInput()];

    const result = preserveInputConfig(newInputs, existingInputs);
    const clonedInputConfig = result[0].config;
    const clonedStreamConfig = result[0].streams[0].config;
    expect(clonedInputConfig).toBeDefined();
    expect(clonedStreamConfig).toBeDefined();
    if (clonedInputConfig && clonedStreamConfig) {
      clonedInputConfig.osquery.value.packs.p1.queries.q1 = 'mutated';
      clonedStreamConfig.extra.value.nested.key = 'mutated';
    }

    expect(existingConfig.osquery.value.packs.p1.queries.q1).toBe('a');
    expect(existingStreamConfig.extra.value.nested.key).toBe('orig');
  });

  it('leaves inputs without prior config or with null/undefined config untouched without adding a config key', () => {
    const existingInputs = [
      makeInput({ type: 'no_config', streams: [makeStream('a.log')] }),
      makeInput({
        type: 'null_config',
        config: null as unknown as NewPackagePolicyInput['config'],
        streams: [
          makeStream('b.log', {
            config: null as unknown as NewPackagePolicyInputStream['config'],
          }),
        ],
      }),
    ];
    const newInputs = [
      makeInput({ type: 'no_config', streams: [makeStream('a.log')] }),
      makeInput({ type: 'null_config', streams: [makeStream('b.log')] }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result).toBe(newInputs);
    expect('config' in result[0]).toBe(false);
    expect('config' in result[0].streams[0]).toBe(false);
    expect('config' in result[1]).toBe(false);
    expect('config' in result[1].streams[0]).toBe(false);
  });

  it('preserves empty-object config when present on existing input or stream', () => {
    const existingInputs = [
      makeInput({
        config: {},
        streams: [makeStream('osquery_manager.result', { config: {} })],
      }),
    ];
    const newInputs = [makeInput()];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({});
    expect(result[0].streams[0].config).toEqual({});
  });

  it('does not overwrite config already present (including null) on a new input or stream', () => {
    const existingInputs = [
      makeInput({
        config: { old: { value: 1 } },
        streams: [makeStream('osquery_manager.result', { config: { oldStream: { value: 1 } } })],
      }),
      makeInput({
        type: 'explicit_null',
        config: { old: { value: 2 } },
        streams: [makeStream('null.log', { config: { oldStream: { value: 2 } } })],
      }),
    ];
    const newInputs = [
      makeInput({
        config: { fresh: { value: 2 } },
        streams: [makeStream('osquery_manager.result', { config: { freshStream: { value: 2 } } })],
      }),
      makeInput({
        type: 'explicit_null',
        config: null as unknown as NewPackagePolicyInput['config'],
        streams: [
          makeStream('null.log', {
            config: null as unknown as NewPackagePolicyInputStream['config'],
          }),
        ],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({ fresh: { value: 2 } });
    expect(result[0].streams[0].config).toEqual({ freshStream: { value: 2 } });
    expect(result[1].config).toBeNull();
    expect(result[1].streams[0].config).toBeNull();
  });

  it('preserves config on disabled inputs and disabled streams', () => {
    const existingInputs = [
      makeInput({
        enabled: true,
        config: { osquery: { value: { packs: { p1: {} } } } },
        streams: [
          makeStream('osquery_manager.result', {
            enabled: true,
            config: { stream_cfg: { value: 'keep' } },
          }),
        ],
      }),
    ];
    const newInputs = [
      makeInput({
        enabled: false,
        streams: [makeStream('osquery_manager.result', { enabled: false })],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].enabled).toBe(false);
    expect(result[0].config).toEqual({ osquery: { value: { packs: { p1: {} } } } });
    expect(result[0].streams[0].enabled).toBe(false);
    expect(result[0].streams[0].config).toEqual({ stream_cfg: { value: 'keep' } });
  });

  it('skips duplicate input identities on the existing side without guessing input or stream config', () => {
    const existingInputs = [
      makeInput({
        config: { first: { value: 1 } },
        streams: [makeStream('osquery_manager.result', { config: { s1: { value: 1 } } })],
      }),
      makeInput({
        config: { second: { value: 2 } },
        streams: [makeStream('osquery_manager.result', { config: { s2: { value: 2 } } })],
      }),
      makeInput({ type: 'unique_type', config: { unique: { value: true } } }),
    ];
    const newInputs = [makeInput(), makeInput({ type: 'unique_type' })];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toBeUndefined();
    expect(result[0].streams[0].config).toBeUndefined();
    expect(result[1].config).toEqual({ unique: { value: true } });
  });

  it('skips duplicate input identities on the new side without guessing input or stream config', () => {
    const existingInputs = [
      makeInput({
        config: { only: { value: 1 } },
        streams: [makeStream('osquery_manager.result', { config: { s1: { value: 1 } } })],
      }),
    ];
    const newInputs = [makeInput(), makeInput()];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toBeUndefined();
    expect(result[0].streams[0].config).toBeUndefined();
    expect(result[1].config).toBeUndefined();
    expect(result[1].streams[0].config).toBeUndefined();
  });

  it('disambiguates inputs with the same type and policy_template using input.name and normalizes empty name', () => {
    const existingInputs = [
      makeInput({ name: 'input_a', config: { a: { value: 1 } } }),
      makeInput({ name: 'input_b', config: { b: { value: 2 } } }),
      makeInput({ type: 'empty_name_type', name: '', config: { empty: { value: 3 } } }),
    ];
    const newInputs = [
      makeInput({ name: 'input_b' }),
      makeInput({ name: 'input_a' }),
      makeInput({ type: 'empty_name_type' }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({ b: { value: 2 } });
    expect(result[1].config).toEqual({ a: { value: 1 } });
    expect(result[2].config).toEqual({ empty: { value: 3 } });
  });

  it('does not cross-match inputs with different non-empty policy_templates', () => {
    const existingInputs = [
      makeInput({ policy_template: 'tpl_a', type: 'logfile', config: { a: { value: 1 } } }),
    ];
    const newInputs = [makeInput({ policy_template: 'tpl_b', type: 'logfile' })];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toBeUndefined();
  });

  it('skips duplicate stream datasets on either side while preserving unique sibling streams', () => {
    const existingInputs = [
      makeInput({
        streams: [
          makeStream('dup.dataset', { config: { a: { value: 1 } } }),
          makeStream('dup.dataset', { config: { b: { value: 2 } } }),
          makeStream('unique.dataset', { config: { c: { value: 3 } } }),
        ],
      }),
    ];
    const newInputs = [
      makeInput({
        streams: [makeStream('dup.dataset'), makeStream('unique.dataset')],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].streams[0].config).toBeUndefined();
    expect(result[0].streams[1].config).toEqual({ c: { value: 3 } });

    const newWithDupStreams = [
      makeInput({
        streams: [makeStream('unique.dataset'), makeStream('unique.dataset')],
      }),
    ];
    const result2 = preserveInputConfig(newWithDupStreams, existingInputs);
    expect(result2[0].streams[0].config).toBeUndefined();
    expect(result2[0].streams[1].config).toBeUndefined();
  });

  it('falls back to legacy existing inputs without policy_template when unambiguous on both sides', () => {
    const existingInputs = [
      makeInput({
        policy_template: undefined,
        type: 'endpoint',
        config: { policy: { value: { id: 'ep-1' } } },
        streams: [],
      }),
    ];
    const newInputs = [
      makeInput({
        policy_template: 'endpoint',
        type: 'endpoint',
        streams: [],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({ policy: { value: { id: 'ep-1' } } });
  });

  it('does not use legacy policy_template fallback when ambiguous on either side', () => {
    // Multiple new templates sharing type and effective name
    const existingSingleLegacy = [
      makeInput({
        policy_template: undefined,
        type: 'logfile',
        config: { legacy: { value: true } },
        streams: [],
      }),
    ];
    const newMultipleTemplates = [
      makeInput({ policy_template: 'template_a', type: 'logfile', streams: [] }),
      makeInput({ policy_template: 'template_b', type: 'logfile', streams: [] }),
    ];
    const resultMultipleNew = preserveInputConfig(newMultipleTemplates, existingSingleLegacy);
    expect(resultMultipleNew[0].config).toBeUndefined();
    expect(resultMultipleNew[1].config).toBeUndefined();

    // Duplicate legacy existing inputs
    const existingDuplicateLegacy = [
      makeInput({ policy_template: undefined, type: 'logfile', config: { a: { value: 1 } } }),
      makeInput({ policy_template: undefined, type: 'logfile', config: { b: { value: 2 } } }),
    ];
    const newSingle = [makeInput({ policy_template: 'template_a', type: 'logfile' })];
    expect(preserveInputConfig(newSingle, existingDuplicateLegacy)[0].config).toBeUndefined();

    // Mixed templated + legacy existing inputs with same (type, effectiveName)
    const existingMixed = [
      makeInput({ policy_template: 'tpl_a', type: 'logfile', config: { a: { value: 1 } } }),
      makeInput({ policy_template: undefined, type: 'logfile', config: { legacy: { value: 2 } } }),
    ];
    const newDifferentTemplate = [makeInput({ policy_template: 'tpl_b', type: 'logfile' })];
    expect(preserveInputConfig(newDifferentTemplate, existingMixed)[0].config).toBeUndefined();

    // Exact-match ambiguity on existing side with an additional legacy input present
    const existingExactAmbiguousPlusLegacy = [
      makeInput({ policy_template: 'tpl_a', type: 'logfile', config: { a: { value: 1 } } }),
      makeInput({ policy_template: 'tpl_a', type: 'logfile', config: { b: { value: 2 } } }),
      makeInput({ policy_template: undefined, type: 'logfile', config: { legacy: { value: 3 } } }),
    ];
    const newExactTarget = [makeInput({ policy_template: 'tpl_a', type: 'logfile' })];
    expect(
      preserveInputConfig(newExactTarget, existingExactAmbiguousPlusLegacy)[0].config
    ).toBeUndefined();
  });

  it('preserves config across same-type migrate_from input renames when unambiguous', () => {
    const existingInputs = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        config: { otel: { value: { kept: true } } },
        streams: [makeStream('nginx.access', { config: { stream_cfg: { value: 1 } } })],
      }),
    ];
    const newRenamed = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        migrate_from: 'otelcol',
        streams: [makeStream('nginx.access')],
      }),
    ];

    const result = preserveInputConfig(newRenamed, existingInputs);
    expect(result[0].config).toEqual({ otel: { value: { kept: true } } });
    expect(result[0].streams[0].config).toEqual({ stream_cfg: { value: 1 } });

    // Does not guess on 1->N migrate_from splits
    const newSplit = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'otel_a',
        migrate_from: 'otelcol',
        streams: [],
      }),
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'otel_b',
        migrate_from: 'otelcol',
        streams: [],
      }),
    ];
    const splitResult = preserveInputConfig(newSplit, existingInputs);
    expect(splitResult[0].config).toBeUndefined();
    expect(splitResult[1].config).toBeUndefined();

    // Does not steal config if the original source identity still exact-matches a sibling new input
    const newWithOriginalStillPresent = [
      makeInput({ policy_template: 'nginx', type: 'otelcol', streams: [] }),
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        migrate_from: 'otelcol',
        streams: [],
      }),
    ];
    const nonStealingResult = preserveInputConfig(newWithOriginalStillPresent, existingInputs);
    expect(nonStealingResult[0].config).toEqual({ otel: { value: { kept: true } } });
    expect(nonStealingResult[1].config).toBeUndefined();
  });

  it('handles package version upgrades that add and remove inputs and streams', () => {
    const existingInputs = [
      makeInput({
        policy_template: 'kept',
        type: 'osquery',
        config: { osquery: { value: { packs: { p1: {} } } } },
        streams: [
          makeStream('kept.stream', { config: { s1: { value: 1 } } }),
          makeStream('removed.stream', { config: { s2: { value: 2 } } }),
        ],
      }),
      makeInput({
        policy_template: 'removed',
        type: 'legacy',
        config: { old: { value: true } },
        streams: [],
      }),
    ];
    const newInputs = [
      makeInput({
        policy_template: 'kept',
        type: 'osquery',
        streams: [makeStream('kept.stream'), makeStream('added.stream')],
      }),
      makeInput({
        policy_template: 'added',
        type: 'new_type',
        streams: [],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result).toHaveLength(2);
    expect(result[0].config).toEqual({ osquery: { value: { packs: { p1: {} } } } });
    expect(result[0].streams[0].config).toEqual({ s1: { value: 1 } });
    expect(result[0].streams[1].config).toBeUndefined();
    expect(result[1].config).toBeUndefined();
  });

  it('returns newInputs unchanged when either array is empty or existingInputs is undefined', () => {
    const newInputs = [makeInput()];
    expect(preserveInputConfig(newInputs, [])).toBe(newInputs);
    expect(preserveInputConfig(newInputs, undefined)).toBe(newInputs);
    expect(preserveInputConfig([], [makeInput()])).toEqual([]);
  });
});
