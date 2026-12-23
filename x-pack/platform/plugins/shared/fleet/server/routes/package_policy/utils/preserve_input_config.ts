/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { cloneDeep } from 'lodash';

import type { NewPackagePolicyInput } from '../../../types';
import type { NewPackagePolicyInputStream } from '../../../../common';

// Normalize empty-string `input.name` (permitted by PackagePolicyInputsSchema) to `input.type`
// so stored inputs with `name: ''` still match template-rebuilt inputs where falsy names are omitted.
const getNormalizedInputEffectiveName = (input: NewPackagePolicyInput): string =>
  input.name || input.type;

const getExactInputIdentity = (input: NewPackagePolicyInput): string =>
  JSON.stringify([input.policy_template || '', input.type, getNormalizedInputEffectiveName(input)]);

const getFallbackInputIdentity = (input: NewPackagePolicyInput): string =>
  JSON.stringify([input.type, getNormalizedInputEffectiveName(input)]);

const getMigrateFromInputIdentity = (input: NewPackagePolicyInput): string | undefined =>
  input.migrate_from && !input.deprecated
    ? JSON.stringify([input.policy_template || '', input.type, input.migrate_from])
    : undefined;

const preserveStreamConfig = (
  newStreams: NewPackagePolicyInputStream[],
  existingStreams?: ReadonlyArray<NewPackagePolicyInputStream>
): NewPackagePolicyInputStream[] => {
  if (!newStreams.length || !existingStreams?.length) {
    return newStreams;
  }

  const existingCounts = new Map<string, number>();
  const existingByDataset = new Map<string, NewPackagePolicyInputStream>();
  for (const stream of existingStreams) {
    const dataset = stream.data_stream?.dataset;
    if (!dataset) {
      continue;
    }
    existingCounts.set(dataset, (existingCounts.get(dataset) ?? 0) + 1);
    existingByDataset.set(dataset, stream);
  }

  const newCounts = new Map<string, number>();
  for (const stream of newStreams) {
    const dataset = stream.data_stream?.dataset;
    if (!dataset) {
      continue;
    }
    newCounts.set(dataset, (newCounts.get(dataset) ?? 0) + 1);
  }

  let changed = false;
  const updatedStreams = newStreams.map((newStream) => {
    const dataset = newStream.data_stream?.dataset;
    if (
      !dataset ||
      newStream.config !== undefined ||
      newCounts.get(dataset) !== 1 ||
      existingCounts.get(dataset) !== 1
    ) {
      return newStream;
    }

    const matchedStream = existingByDataset.get(dataset);
    if (matchedStream?.config == null) {
      return newStream;
    }

    changed = true;
    return {
      ...newStream,
      config: cloneDeep(matchedStream.config),
    };
  });

  return changed ? updatedStreams : newStreams;
};

/**
 * Carries over input- and stream-level `config` from existing policy inputs onto rebuilt simplified inputs when identities match unambiguously.
 */
export const preserveInputConfig = (
  newInputs: NewPackagePolicyInput[],
  existingInputs?: ReadonlyArray<NewPackagePolicyInput>
): NewPackagePolicyInput[] => {
  if (!newInputs?.length || !existingInputs?.length) {
    return newInputs;
  }

  const existingExactCounts = new Map<string, number>();
  const existingExactByKey = new Map<string, NewPackagePolicyInput>();
  const existingFallbackCounts = new Map<string, number>();
  const existingLegacyCounts = new Map<string, number>();
  const existingLegacyByKey = new Map<string, NewPackagePolicyInput>();

  for (const input of existingInputs) {
    const exactKey = getExactInputIdentity(input);
    existingExactCounts.set(exactKey, (existingExactCounts.get(exactKey) ?? 0) + 1);
    existingExactByKey.set(exactKey, input);

    const fallbackKey = getFallbackInputIdentity(input);
    existingFallbackCounts.set(fallbackKey, (existingFallbackCounts.get(fallbackKey) ?? 0) + 1);

    if (!input.policy_template) {
      existingLegacyCounts.set(fallbackKey, (existingLegacyCounts.get(fallbackKey) ?? 0) + 1);
      existingLegacyByKey.set(fallbackKey, input);
    }
  }

  const newExactCounts = new Map<string, number>();
  const newFallbackCounts = new Map<string, number>();
  const newMigrateFromCounts = new Map<string, number>();
  for (const input of newInputs) {
    const exactKey = getExactInputIdentity(input);
    newExactCounts.set(exactKey, (newExactCounts.get(exactKey) ?? 0) + 1);

    const fallbackKey = getFallbackInputIdentity(input);
    newFallbackCounts.set(fallbackKey, (newFallbackCounts.get(fallbackKey) ?? 0) + 1);

    const migrateKey = getMigrateFromInputIdentity(input);
    if (migrateKey) {
      newMigrateFromCounts.set(migrateKey, (newMigrateFromCounts.get(migrateKey) ?? 0) + 1);
    }
  }

  // First pass: resolve candidate matches and count claims per existing input to enforce strict 1-to-1 matching across all branches.
  const candidateMatches: Array<NewPackagePolicyInput | undefined> = [];
  const existingClaimCounts = new Map<NewPackagePolicyInput, number>();

  for (const newInput of newInputs) {
    const exactKey = getExactInputIdentity(newInput);
    const migrateKey = getMigrateFromInputIdentity(newInput);
    let candidate: NewPackagePolicyInput | undefined;

    if (newExactCounts.get(exactKey) === 1 && existingExactCounts.get(exactKey) === 1) {
      candidate = existingExactByKey.get(exactKey);
    } else if (
      migrateKey &&
      newExactCounts.get(exactKey) === 1 &&
      (existingExactCounts.get(exactKey) ?? 0) === 0 &&
      (newExactCounts.get(migrateKey) ?? 0) === 0 &&
      newMigrateFromCounts.get(migrateKey) === 1 &&
      existingExactCounts.get(migrateKey) === 1
    ) {
      // Match same-type, same-template input renames declared via `migrate_from` when unambiguous.
      candidate = existingExactByKey.get(migrateKey);
    } else if (newInput.policy_template && (existingExactCounts.get(exactKey) ?? 0) === 0) {
      // Fall back to legacy stored inputs without `policy_template` only when unambiguous across all inputs on both sides.
      const fallbackKey = getFallbackInputIdentity(newInput);
      if (
        newFallbackCounts.get(fallbackKey) === 1 &&
        existingFallbackCounts.get(fallbackKey) === 1 &&
        existingLegacyCounts.get(fallbackKey) === 1
      ) {
        candidate = existingLegacyByKey.get(fallbackKey);
      }
    }

    candidateMatches.push(candidate);
    if (candidate) {
      existingClaimCounts.set(candidate, (existingClaimCounts.get(candidate) ?? 0) + 1);
    }
  }

  let changed = false;
  const updatedInputs = newInputs.map((newInput, index) => {
    const matchedExisting = candidateMatches[index];
    if (!matchedExisting || existingClaimCounts.get(matchedExisting) !== 1) {
      return newInput;
    }

    const updatedStreams = preserveStreamConfig(newInput.streams, matchedExisting.streams);
    const preservedConfig =
      newInput.config === undefined && matchedExisting.config != null
        ? cloneDeep(matchedExisting.config)
        : undefined;

    if (preservedConfig === undefined && updatedStreams === newInput.streams) {
      return newInput;
    }

    changed = true;
    return {
      ...newInput,
      ...(preservedConfig !== undefined ? { config: preservedConfig } : {}),
      streams: updatedStreams,
    };
  });

  return changed ? updatedInputs : newInputs;
};
