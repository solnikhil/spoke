function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function normalizeWords(text) {
  if (typeof text !== 'string') return [];
  const cleaned = text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/'/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return cleaned ? cleaned.split(/\s+/) : [];
}

export function editCounts(referenceTokens, hypothesisTokens) {
  const reference = Array.isArray(referenceTokens) ? referenceTokens : [];
  const hypothesis = Array.isArray(hypothesisTokens) ? hypothesisTokens : [];
  const rows = reference.length + 1;
  const columns = hypothesis.length + 1;
  const distance = new Uint32Array(rows * columns);
  for (let row = 0; row < rows; row++) distance[row * columns] = row;
  for (let column = 0; column < columns; column++) distance[column] = column;
  for (let row = 1; row < rows; row++) {
    for (let column = 1; column < columns; column++) {
      const cost = reference[row - 1] === hypothesis[column - 1] ? 0 : 1;
      const diagonal = distance[(row - 1) * columns + column - 1] + cost;
      const up = distance[(row - 1) * columns + column] + 1;
      const left = distance[row * columns + column - 1] + 1;
      distance[row * columns + column] = Math.min(diagonal, up, left);
    }
  }
  let row = reference.length;
  let column = hypothesis.length;
  let substitutions = 0;
  let deletions = 0;
  let insertions = 0;
  while (row > 0 || column > 0) {
    if (row > 0 && column > 0) {
      const cost = reference[row - 1] === hypothesis[column - 1] ? 0 : 1;
      if (distance[row * columns + column] === distance[(row - 1) * columns + column - 1] + cost) {
        if (cost === 1) substitutions++;
        row--;
        column--;
        continue;
      }
    }
    if (row > 0 && distance[row * columns + column] === distance[(row - 1) * columns + column] + 1) {
      deletions++;
      row--;
      continue;
    }
    insertions++;
    column--;
  }
  return {
    referenceWords: reference.length,
    hypothesisWords: hypothesis.length,
    substitutions,
    deletions,
    insertions,
    wordErrors: substitutions + deletions + insertions,
  };
}

export function termHits(terms, hypothesisTokens) {
  const hits = [];
  const misses = [];
  const tokens = Array.isArray(hypothesisTokens) ? hypothesisTokens : [];
  for (const term of Array.isArray(terms) ? terms : []) {
    const wanted = normalizeWords(term);
    let found = wanted.length > 0;
    if (found) {
      found = false;
      for (let start = 0; start + wanted.length <= tokens.length; start++) {
        let match = true;
        for (let offset = 0; offset < wanted.length; offset++) {
          if (tokens[start + offset] !== wanted[offset]) {
            match = false;
            break;
          }
        }
        if (match) {
          found = true;
          break;
        }
      }
    }
    if (found) hits.push(term);
    else misses.push(term);
  }
  return { hits, misses };
}

export function scoreTranscript(reference, hypothesis) {
  const referenceTokens = normalizeWords(reference);
  const hypothesisTokens = normalizeWords(hypothesis);
  const counts = editCounts(referenceTokens, hypothesisTokens);
  return {
    referenceTokens,
    hypothesisTokens,
    normalizedReference: referenceTokens.join(' '),
    normalizedHypothesis: hypothesisTokens.join(' '),
    counts,
    wer: counts.referenceWords > 0 ? counts.wordErrors / counts.referenceWords : counts.wordErrors > 0 ? 1 : 0,
  };
}

export function latencyStats(values) {
  const numbers = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (numbers.length === 0) return { count: 0, minMs: null, meanMs: null, medianMs: null, p95Ms: null, maxMs: null };
  const middle = Math.floor(numbers.length / 2);
  const median = numbers.length % 2 === 1 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
  const p95 = numbers[Math.ceil(0.95 * numbers.length) - 1];
  const mean = numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
  return {
    count: numbers.length,
    minMs: round(numbers[0]),
    meanMs: round(mean),
    medianMs: round(median),
    p95Ms: round(p95),
    maxMs: round(numbers[numbers.length - 1]),
  };
}

function bucket(rows) {
  const completed = rows.filter((row) => row.completed === true && row.counts);
  const totals = {
    trials: rows.length,
    completed: completed.length,
    failed: rows.length - completed.length,
    emptyFinals: completed.filter((row) => row.counts.hypothesisWords === 0).length,
    referenceWords: 0,
    hypothesisWords: 0,
    substitutions: 0,
    deletions: 0,
    insertions: 0,
    wordErrors: 0,
    technicalTerms: 0,
    technicalTermHits: 0,
  };
  for (const row of completed) {
    totals.referenceWords += row.counts.referenceWords;
    totals.hypothesisWords += row.counts.hypothesisWords;
    totals.substitutions += row.counts.substitutions;
    totals.deletions += row.counts.deletions;
    totals.insertions += row.counts.insertions;
    totals.wordErrors += row.counts.wordErrors;
    totals.technicalTerms += row.technicalTerms.length;
    totals.technicalTermHits += row.technicalTermHits;
  }
  const wer = totals.referenceWords > 0 ? totals.wordErrors / totals.referenceWords : null;
  const utteranceWerMean = completed.length > 0 ? completed.reduce((sum, row) => sum + row.wer, 0) / completed.length : null;
  return { completed, totals, wer, utteranceWerMean };
}

export function aggregateTrials(trials) {
  const rows = Array.isArray(trials) ? trials : [];
  const all = bucket(rows);
  const technical = bucket(rows.filter((row) => row.category === 'technical'));
  const general = bucket(rows.filter((row) => row.category !== 'technical'));
  const completed = all.completed;
  const counts = {
    ...all.totals,
    firstPartial: completed.filter((row) => Number.isFinite(row.firstPartialMs)).length,
    finals: completed.filter((row) => Number.isFinite(row.finalMs)).length,
    endpointFinals: completed.filter((row) => row.finalizedBy === 'endpoint').length,
    closeFinals: completed.filter((row) => row.finalizedBy === 'close').length,
    totalAttempts: rows.reduce((sum, row) => sum + (Number.isInteger(row.attempts) ? row.attempts : 1), 0),
    retriedTrials: rows.filter((row) => (Number.isInteger(row.attempts) ? row.attempts : 1) > 1).length,
  };
  return {
    counts,
    wer: round(all.wer, 6),
    werPercent: round(all.wer === null ? null : all.wer * 100, 3),
    utteranceWerMean: round(all.utteranceWerMean, 6),
    technicalWer: round(technical.wer, 6),
    generalWer: round(general.wer, 6),
    technicalTermRecall: counts.technicalTerms > 0 ? round(counts.technicalTermHits / counts.technicalTerms, 6) : null,
    technical: {
      completed: technical.completed.length,
      referenceWords: technical.totals.referenceWords,
      wordErrors: technical.totals.wordErrors,
      wer: round(technical.wer, 6),
    },
    general: {
      completed: general.completed.length,
      referenceWords: general.totals.referenceWords,
      wordErrors: general.totals.wordErrors,
      wer: round(general.wer, 6),
    },
    latencyMs: {
      firstPartial: latencyStats(completed.map((row) => row.firstPartialMs)),
      final: latencyStats(completed.map((row) => row.finalMs)),
      finalization: latencyStats(completed.map((row) => row.finalizationMs)),
      startup: latencyStats(completed.map((row) => row.startupMs)),
    },
    updates: latencyStats(completed.map((row) => row.updates)),
  };
}
