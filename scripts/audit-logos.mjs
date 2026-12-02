import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';

const catalogPath = new URL('../logos_clean.json', import.meta.url);
const logoBase = 'https://pub-e180267a78614921b022128e601edd36.r2.dev/';
const expectedCount = 20_636;
const numericId = /^[0-9]+$/;
const invisible = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const help = `Usage: node scripts/audit-logos.mjs [options]

Without options, checks logos_clean.json locally. No network requests.

  --sample N         Check N distinct PNGs selected deterministically
  --seed VALUE       Sample seed (default: 42)
  --full             Check every catalog PNG. Explicit opt-in; makes thousands of GETs
  --concurrency N    Maximum concurrent requests, 1–32 (default: 8)
  --timeout MS       Timeout per request, including the response body (default: 10000)
  --output PATH      Write a JSON report to a new file
  --help             Show this help

Network modes use GET only and retry a transport error at most once.
For a required system proxy or CA, Node.js 24 supports NODE_USE_ENV_PROXY=1
and NODE_USE_SYSTEM_CA=1. Similar-name warnings do not affect the exit code.`;

function integer(value, option, maximum) {
  const number = Number(value);
  if (!numericId.test(value) || !Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw new Error(`${option} must be an integer from 1 to ${maximum}`);
  }
  return number;
}

function readOptions() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      sample: { type: 'string' },
      seed: { type: 'string', default: '42' },
      full: { type: 'boolean' },
      concurrency: { type: 'string', default: '8' },
      timeout: { type: 'string', default: '10000' },
      output: { type: 'string' },
    },
  });
  if (values.help) return values;
  if (values.full && values.sample !== undefined) throw new Error('Choose either --sample or --full');
  return {
    ...values,
    mode: values.full ? 'full' : values.sample === undefined ? 'local' : 'sample',
    sample: values.sample === undefined ? undefined : integer(values.sample, '--sample', expectedCount),
    concurrency: integer(values.concurrency, '--concurrency', 32),
    timeout: integer(values.timeout, '--timeout', 2_147_483_647),
  };
}

// JSON.parse validates syntax but overwrites repeated keys. Read the original
// top-level member names with JSON string escaping intact to detect duplicates.
function memberIds(source) {
  const ids = [];
  let depth = 0;
  let previous;
  for (const [token] of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:]/g)) {
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') depth--;
    if (token === ':' && depth === 1) ids.push(JSON.parse(previous));
    previous = token;
  }
  return ids;
}

async function auditCatalog() {
  const report = { entries: 0, uniqueIds: 0, errors: [], warnings: [] };
  const error = (code, message, id) => report.errors.push({ code, message, id });
  let source;
  let catalog;
  try {
    source = await readFile(catalogPath, 'utf8');
    catalog = JSON.parse(source);
  } catch (problem) {
    error('invalid-catalog', problem.message);
    return { report, ids: [] };
  }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    error('invalid-catalog', 'Expected a JSON object keyed by club ID');
    return { report, ids: [] };
  }

  const members = memberIds(source);
  const seen = new Set();
  for (const id of members) {
    if (seen.has(id)) error('duplicate-id', 'Duplicate ID', id);
    seen.add(id);
  }
  report.entries = members.length;
  report.uniqueIds = seen.size;
  if (seen.size !== expectedCount) {
    error('unexpected-count', `Expected ${expectedCount} unique IDs, found ${seen.size}`);
  }

  const names = new Map();
  for (const [id, name] of Object.entries(catalog)) {
    if (!numericId.test(id)) error('invalid-id', 'ID must contain only ASCII digits', id);
    if (typeof name !== 'string') {
      error('invalid-name', 'Name must be a string', id);
      continue;
    }
    if (!name.trim()) error('empty-name', 'Name must not be empty', id);
    if (name.trim() !== name) error('untrimmed-name', 'Name has leading or trailing whitespace', id);
    if (name.normalize('NFC') !== name) error('non-nfc-name', 'Name is not in Unicode NFC', id);
    const codePoints = [...new Set(name.match(invisible) ?? [])]
      .map((character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
    if (codePoints.length) error('invisible-characters', `Name contains ${codePoints.join(', ')}`, id);

    const normalized = name.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ')
      .replace(/[\p{P}\s]+$/gu, '');
    if (normalized) {
      if (!names.has(normalized)) names.set(normalized, []);
      names.get(normalized).push({ id, name });
    }
  }
  for (const [normalized, clubs] of names) {
    if (clubs.length > 1) report.warnings.push({ code: 'similar-names', normalized, clubs });
  }
  return { report, ids: [...seen].filter((id) => numericId.test(id)) };
}

function sampleIds(ids, count, seed) {
  if (count > ids.length) throw new Error(`Sample of ${count} requires at least that many valid IDs; found ${ids.length}`);
  // Rank by a seeded hash so the sample does not depend on catalog key order.
  return ids.map((id) => ({ id, rank: createHash('sha256').update(seed + '\0' + id).digest() }))
    .sort((a, b) => Buffer.compare(a.rank, b.rank))
    .slice(0, count)
    .map(({ id }) => id);
}

async function fetchPng(url, timeout) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  });
  const status = response.status;
  if (status !== 200) {
    await response.body?.cancel().catch(() => {});
    return { status, result: [404, 410].includes(status) ? 'missing' : 'httpError', reason: `HTTP ${status}` };
  }

  const header = Buffer.alloc(33);
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    if (bytes < header.length) {
      header.set(chunk.subarray(0, header.length - bytes), bytes);
    }
    bytes += chunk.length;
  }

  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const problems = [];
  if (contentType !== 'image/png') problems.push(`unexpected Content-Type: ${contentType ?? '(missing)'}`);
  if (!bytes) problems.push('empty body');
  else if (bytes < signature.length || !header.subarray(0, 8).equals(signature)) {
    problems.push('invalid PNG signature');
  } else if (bytes < header.length || header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') {
    problems.push('missing or incomplete PNG IHDR');
  } else {
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    if (!width || !height) problems.push('PNG dimensions must be positive');
    if (!problems.length) return { status, result: 'ok', bytes, width, height };
  }
  return { status, result: 'damaged', bytes, reason: problems.join('; ') };
}

async function checkLogo(id, timeout) {
  const url = `${logoBase}${id}.png`;
  for (let requests = 1; requests <= 2; requests++) {
    try {
      return { id, url, requests, ...await fetchPng(url, timeout) };
    } catch (error) {
      if (requests === 2) {
        const cause = error.cause?.code;
        const reason = cause ? `${error.message} (${cause})` : error.message;
        return { id, url, requests, result: 'networkError', reason };
      }
    }
  }
}

async function auditLogos(ids, { concurrency, timeout }) {
  const files = Array(ids.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
    while (index < ids.length) {
      const current = index++;
      files[current] = await checkLogo(ids[current], timeout);
    }
  }));

  const counts = { ok: 0, missing: 0, damaged: 0, networkError: 0, httpError: 0 };
  const sizes = { '<32 KiB': 0, '32–<64 KiB': 0, '64–<128 KiB': 0, '128–<256 KiB': 0, '≥256 KiB': 0 };
  const resolutions = Object.create(null);
  let httpRequests = 0;
  const valid = [];
  for (const file of files) {
    counts[file.result]++;
    httpRequests += file.requests;
    if (file.result !== 'ok') continue;
    valid.push(file);
    const bucket = file.bytes < 32 * 1024 ? '<32 KiB' : file.bytes < 64 * 1024 ? '32–<64 KiB'
      : file.bytes < 128 * 1024 ? '64–<128 KiB' : file.bytes < 256 * 1024 ? '128–<256 KiB' : '≥256 KiB';
    sizes[bucket]++;
    const resolution = `${file.width}×${file.height}`;
    resolutions[resolution] = (resolutions[resolution] ?? 0) + 1;
  }
  return {
    checked: files.length, httpRequests, counts, sizes, resolutions,
    largest: valid.sort((a, b) => b.bytes - a.bytes).slice(0, 10), files,
  };
}

function printReport({ mode, seed, catalog, png, elapsedMs }) {
  console.log(`Mode: ${mode}${mode === 'sample' ? `; seed: ${JSON.stringify(seed)}` : ''}`);
  console.log(`Catalog: ${catalog.entries} entries, ${catalog.uniqueIds} unique IDs, ${catalog.errors.length} errors, ${catalog.warnings.length} similar-name groups`);
  for (const issue of catalog.errors) {
    const id = issue.id === undefined ? '' : ` ID ${JSON.stringify(issue.id)}:`;
    console.log(`  [${issue.code}]${id} ${issue.message}`);
  }
  for (const { clubs } of catalog.warnings.slice(0, 10)) {
    console.log(`  [similar-names] ${clubs.map(({ id, name }) => `${id} ${JSON.stringify(name)}`).join(' / ')}`);
  }
  if (catalog.warnings.length > 10) console.log('  Use --output for all similar-name groups.');
  if (png.checked) {
    console.log(`PNG: ${png.checked} checked; ${Object.entries(png.counts).map(([key, count]) => `${key}=${count}`).join(', ')}`);
    for (const file of png.files.filter(({ result }) => result !== 'ok')) {
      console.log(`  [${file.result}] ID ${file.id} ${file.url}: ${file.reason}`);
    }
    if (png.counts.ok) {
      console.log('Size distribution:', JSON.stringify(png.sizes));
      console.log('Resolution distribution:', JSON.stringify(png.resolutions));
      console.log('Largest PNGs:');
      for (const file of png.largest) {
        console.log(`  ID ${file.id}: ${file.bytes} bytes, ${file.width}×${file.height}`);
      }
    }
  } else {
    console.log('PNG: 0 checked');
  }
  console.log(`HTTP requests: ${png.httpRequests}; elapsed: ${(elapsedMs / 1000).toFixed(2)} s`);
}

async function main() {
  const start = performance.now();
  const options = readOptions();
  if (options.help) {
    console.log(help);
    return;
  }
  const { report: catalog, ids } = await auditCatalog();
  const selected = options.mode === 'sample' ? sampleIds(ids, options.sample, options.seed)
    : options.mode === 'full' ? ids : [];
  const png = await auditLogos(selected, options);
  const report = {
    mode: options.mode,
    seed: options.mode === 'sample' ? options.seed : null,
    catalog,
    png,
    elapsedMs: Math.round(performance.now() - start),
  };
  printReport(report);
  if (options.output !== undefined) {
    await writeFile(options.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(`JSON report: ${options.output}`);
  }
  if (catalog.errors.length || png.checked !== png.counts.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Logo audit failed: ${error.message}`);
  process.exitCode = 1;
});
