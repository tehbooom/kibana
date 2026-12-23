/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { NewPackagePolicyInput, NewPackagePolicyInputStream } from '../../../../common/types';

import { preserveInputConfig } from './preserve_input_config';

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

  it('preserves stream config independently when new input already has config or existing input has no config', () => {
    const existingInputs = [
      makeInput({
        type: 'input_with_existing_config',
        config: { old: { value: 1 } },
        streams: [makeStream('a.log', { config: { stream_a: { value: 1 } } })],
      }),
      makeInput({
        type: 'stream_only_config',
        streams: [makeStream('b.log', { config: { stream_b: { value: 2 } } })],
      }),
    ];
    const newInputs = [
      makeInput({
        type: 'input_with_existing_config',
        config: { fresh: { value: 99 } },
        streams: [makeStream('a.log')],
      }),
      makeInput({
        type: 'stream_only_config',
        streams: [makeStream('b.log')],
      }),
    ];

    const result = preserveInputConfig(newInputs, existingInputs);

    expect(result[0].config).toEqual({ fresh: { value: 99 } });
    expect(result[0].streams[0].config).toEqual({ stream_a: { value: 1 } });
    expect('config' in result[1]).toBe(false);
    expect(result[1].streams[0].config).toEqual({ stream_b: { value: 2 } });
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

  it('preserves config across same-type migrate_from input renames while guarding against ambiguity and cross-type moves', () => {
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

    // Cross-type migration (e.g. httpjson -> cel) must NOT copy input-type-specific config
    const existingHttpjson = [
      makeInput({
        policy_template: 'api',
        type: 'httpjson',
        config: { httpjson: { value: { headers: { Authorization: 'x' } } } },
        streams: [],
      }),
    ];
    const newCel = [
      makeInput({
        policy_template: 'api',
        type: 'cel',
        migrate_from: 'httpjson',
        streams: [],
      }),
    ];
    expect(preserveInputConfig(newCel, existingHttpjson)[0].config).toBeUndefined();

    // Duplicate existing source inputs matching migrate_from must not guess
    const duplicateExistingSource = [
      makeInput({ policy_template: 'nginx', type: 'otelcol', config: { a: { value: 1 } } }),
      makeInput({ policy_template: 'nginx', type: 'otelcol', config: { b: { value: 2 } } }),
    ];
    expect(preserveInputConfig(newRenamed, duplicateExistingSource)[0].config).toBeUndefined();

    // Ambiguous exact matches on existing side must not fall through into migrate_from
    const ambiguousExactPlusSource = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        config: { a: { value: 1 } },
      }),
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        config: { b: { value: 2 } },
      }),
      makeInput({ policy_template: 'nginx', type: 'otelcol', config: { source: { value: 3 } } }),
    ];
    expect(preserveInputConfig(newRenamed, ambiguousExactPlusSource)[0].config).toBeUndefined();

    // Duplicate target identity on the new side must not copy config even if only one sets migrate_from
    const newDuplicateTarget = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        migrate_from: 'otelcol',
        streams: [],
      }),
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'filelog_otel',
        streams: [],
      }),
    ];
    const dupTargetResult = preserveInputConfig(newDuplicateTarget, existingInputs);
    expect(dupTargetResult[0].config).toBeUndefined();
    expect(dupTargetResult[1].config).toBeUndefined();

    // Deprecated inputs declaring migrate_from are ignored so active replacement can still match
    const newDeprecatedAndActive = [
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'otel_v2',
        migrate_from: 'otelcol',
        deprecated: { description: 'use otel_v3' },
        streams: [],
      }),
      makeInput({
        policy_template: 'nginx',
        type: 'otelcol',
        name: 'otel_v3',
        migrate_from: 'otelcol',
        streams: [],
      }),
    ];
    const deprecatedAndActiveResult = preserveInputConfig(newDeprecatedAndActive, existingInputs);
    expect(deprecatedAndActiveResult[0].config).toBeUndefined();
    expect(deprecatedAndActiveResult[1].config).toEqual({ otel: { value: { kept: true } } });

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

    // Enforces strict 1-to-1 invariant across migrate_from and legacy-fallback branches
    const existingLegacyLogfile = [
      makeInput({
        policy_template: undefined,
        type: 'logfile',
        config: { legacy: { value: 1 } },
        streams: [],
      }),
    ];
    const newCompetingClaims = [
      makeInput({
        policy_template: undefined,
        type: 'logfile',
        name: 'logfile_v2',
        migrate_from: 'logfile',
        streams: [],
      }),
      makeInput({
        policy_template: 'tpl_a',
        type: 'logfile',
        streams: [],
      }),
    ];
    const competingResult = preserveInputConfig(newCompetingClaims, existingLegacyLogfile);
    expect(competingResult[0].config).toBeUndefined();
    expect(competingResult[1].config).toBeUndefined();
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
