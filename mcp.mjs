import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { appendProgress, progressInput } from './progress.ts';

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const HANDOFF_ID = /^h_[a-f0-9]{32}$/;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function resolveStoreDir() {
  const override = process.env.SPOKE_HANDOFF_DIR?.trim();
  let storeDir;
  if (override) {
    storeDir = path.resolve(override);
  } else {
    const home = os.homedir();
    if (process.platform === 'win32') {
      storeDir = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Spoke', 'handoffs');
    } else if (process.platform === 'darwin') {
      storeDir = path.join(home, 'Library', 'Application Support', 'Spoke', 'handoffs');
    } else {
      storeDir = path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'spoke', 'handoffs');
    }
    storeDir = path.resolve(storeDir);
  }
  if (isInside(PROJECT_ROOT, storeDir) || isInside(storeDir, PROJECT_ROOT)) {
    throw new Error('The Spoke handoff store must live outside the project folder.');
  }
  return storeDir;
}

function isActiveHandoff(value) {
  if (!isRecord(value)) return false;
  const image = value.image;
  return (
    value.schema === 1 &&
    value.approved === true &&
    value.revokedAt === null &&
    typeof value.id === 'string' &&
    HANDOFF_ID.test(value.id) &&
    typeof value.title === 'string' &&
    typeof value.intent === 'string' &&
    typeof value.destination === 'string' &&
    typeof value.destinationLabel === 'string' &&
    (value.scope === 'all' || value.scope === 'selection') &&
    Array.isArray(value.itemIds) &&
    value.itemIds.every((item) => typeof item === 'string') &&
    Array.isArray(value.edgeIds) &&
    value.edgeIds.every((item) => typeof item === 'string') &&
    typeof value.brief === 'string' &&
    typeof value.revision === 'string' &&
    typeof value.approvedAt === 'string' &&
    isRecord(image) &&
    image.mimeType === 'image/png' &&
    typeof image.bytes === 'number' &&
    typeof image.width === 'number' &&
    typeof image.height === 'number' &&
    typeof image.sha256 === 'string'
  );
}

function preview(text, limit) {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= limit) return compact;
  return `${compact.slice(0, limit - 1).trimEnd()}…`;
}

async function readActiveHandoff(storeDir, id) {
  if (typeof id !== 'string' || !HANDOFF_ID.test(id)) return null;
  const metaPath = path.join(storeDir, 'snapshots', id, 'meta.json');
  let raw;
  try {
    raw = await fs.readFile(metaPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isActiveHandoff(parsed) || parsed.id !== id) return null;
  return parsed;
}

async function listActiveHandoffs(storeDir) {
  const snapshotsDir = path.join(storeDir, 'snapshots');
  let entries;
  try {
    entries = await fs.readdir(snapshotsDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const loaded = await Promise.all(
    entries.filter((entry) => HANDOFF_ID.test(entry)).map((entry) => readActiveHandoff(storeDir, entry).catch(() => null)),
  );
  return loaded
    .filter((meta) => meta !== null)
    .sort((left, right) => right.approvedAt.localeCompare(left.approvedAt));
}

function textResult(text) {
  return { content: [{ type: 'text', text }] };
}

function errorResult(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

function unavailableMessage(id) {
  return `No available approved Spoke snapshot matches "${id}". It may not exist, or retrieval may have been revoked. Call list_handoffs to see what is available.`;
}

async function main() {
  const storeDir = resolveStoreDir();
  const server = new McpServer({ name: 'spoke-handoff', version: '1.0.0' });

  server.registerTool(
    'list_handoffs',
    {
      title: 'List approved Spoke handoffs',
      description:
        'List approved, non-revoked Spoke snapshots stored on this device. Returns metadata and a short brief preview, never live drafts or revoked snapshots. Use get_handoff for the full approved prompt and get_board_image for the matching PNG.',
      inputSchema: {},
    },
    async () => {
      try {
        const handoffs = await listActiveHandoffs(storeDir);
        if (handoffs.length === 0) {
          return textResult('No approved Spoke snapshots are available. Publish one in Spoke first.');
        }
        const lines = [`Approved Spoke handoffs (${handoffs.length}). Revoked snapshots are excluded.`];
        for (const handoff of handoffs) {
          lines.push(
            '',
            `- ${handoff.id} — ${handoff.title}`,
            `  Approved: ${handoff.approvedAt}`,
            `  Task: ${handoff.intent} · Destination guidance: ${handoff.destinationLabel}`,
            `  Scope: ${handoff.scope} · ${handoff.itemIds.length} items · ${handoff.edgeIds.length} connections`,
            `  Image: ${handoff.image.width}×${handoff.image.height} PNG · ${handoff.image.bytes} bytes`,
            `  Brief preview: ${preview(handoff.brief, 240)}`,
          );
        }
        lines.push('', 'Next: call get_handoff with an id, then get_board_image with the same id.');
        return textResult(lines.join('\n'));
      } catch {
        return errorResult('Could not read the local Spoke handoff store on this device.');
      }
    },
  );

  server.registerTool(
    'get_handoff',
    {
      title: 'Read an approved Spoke handoff',
      description:
        'Return the exact approved prompt and metadata for one Spoke snapshot. Use the text between BEGIN APPROVED BRIEF and END APPROVED BRIEF as the task instructions. Then call get_board_image with the same id to retrieve the matching PNG. Only approved, non-revoked snapshots are served.',
      inputSchema: {
        id: z.string().min(1).max(80).describe('Snapshot id from list_handoffs, for example h_ followed by 32 hex characters.'),
      },
    },
    async ({ id }) => {
      try {
        const handoff = await readActiveHandoff(storeDir, id.trim());
        if (!handoff) return errorResult(unavailableMessage(id));
        const lines = [
          `Spoke handoff ${handoff.id}`,
          `Title: ${handoff.title}`,
          `Approved: ${handoff.approvedAt}`,
          `Task: ${handoff.intent}`,
          `Destination guidance: ${handoff.destinationLabel}`,
          `Scope: ${handoff.scope} · ${handoff.itemIds.length} items · ${handoff.edgeIds.length} connections`,
          `Image: ${handoff.image.width}×${handoff.image.height} PNG · ${handoff.image.bytes} bytes · sha256 ${handoff.image.sha256}`,
          '',
          '--- BEGIN APPROVED BRIEF ---',
          handoff.brief,
          '--- END APPROVED BRIEF ---',
          '',
          `The brief above is the exact approved prompt. Call get_board_image with id "${handoff.id}" to retrieve the matching PNG.`,
          `Use report_progress with this same id to share short local updates. Optional itemIds must come from ${JSON.stringify(handoff.itemIds)}.`,
          'report_progress also accepts optional evidence for those items: full Git commit refs, repo-relative changed files, test names with outcomes, explicit gaps, and one PNG screenshot. Evidence is stored as agent-reported claims; only the human in Spoke can verify items.',
        ];
        return textResult(lines.join('\n'));
      } catch {
        return errorResult('Could not read the local Spoke handoff store on this device.');
      }
    },
  );

  server.registerTool(
    'get_board_image',
    {
      title: 'Get the approved Spoke board PNG',
      description:
        'Return the exact approved PNG image that matches an approved Spoke handoff. Call get_handoff first for the prompt. Only approved, non-revoked snapshots are served.',
      inputSchema: {
        id: z.string().min(1).max(80).describe('Snapshot id from list_handoffs or get_handoff.'),
      },
    },
    async ({ id }) => {
      try {
        const handoff = await readActiveHandoff(storeDir, id.trim());
        if (!handoff) return errorResult(unavailableMessage(id));
        const pngPath = path.join(storeDir, 'snapshots', handoff.id, 'board.png');
        let png;
        try {
          png = await fs.readFile(pngPath);
        } catch {
          return errorResult('The approved image for this snapshot could not be read from the local Spoke store.');
        }
        const digest = createHash('sha256').update(png).digest('hex');
        if (
          png.length !== handoff.image.bytes ||
          digest !== handoff.image.sha256 ||
          png.length === 0 ||
          png.length > MAX_IMAGE_BYTES ||
          png.length < 33 ||
          !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
          png.toString('ascii', 12, 16) !== 'IHDR'
        ) {
          return errorResult('The approved image failed its integrity check and was not returned.');
        }
        return {
          content: [
            {
              type: 'text',
              text: `Approved board image for "${handoff.title}" (${handoff.id}) · ${handoff.image.width}×${handoff.image.height} PNG · ${handoff.image.bytes} bytes. This is the exact image approved with the brief.`,
            },
            {
              type: 'image',
              data: png.toString('base64'),
              mimeType: 'image/png',
            },
          ],
        };
      } catch {
        return errorResult('Could not read the local Spoke handoff store on this device.');
      }
    },
  );

  server.registerTool(
    'report_progress',
    {
      title: 'Report progress on a published Spoke handoff',
      description:
        'Append a short agent-reported update in Spoke on this device for one approved, non-revoked snapshot, optionally with scoped implementation evidence (per-item Git commit refs, changed files, test outcomes, explicit gaps, and one PNG screenshot). Does not change the snapshot or board. Evidence is recorded as agent claims and is never treated as human verification. Never include secrets or private data.',
      inputSchema: progressInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        const active = () => readActiveHandoff(storeDir, input.id);
        const snapshot = await active();
        if (!snapshot) return errorResult(unavailableMessage(input.id));
        await appendProgress(storeDir, snapshot, input, active);
        return textResult(`Progress saved locally for ${input.id}.`);
      } catch {
        return errorResult(
          'Progress not saved. Check that the snapshot is active, any item IDs are distinct and belong to it, and any evidence uses in-scope item IDs, full commit hashes, repo-relative paths, and a valid PNG screenshot within the size limits.',
        );
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error.';
  process.stderr.write(`Spoke MCP server failed to start: ${message}\n`);
  process.exit(1);
});
