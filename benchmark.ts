import messy from './benchmarkMessy.ts';
import memory from './benchmarkMemory.ts';
import visual from './benchmarkVisual.ts';
import ideas from './benchmarkIdeas.ts';
import speed, { latencyStats } from './benchmarkSpeed.ts';
import integrity from './benchmarkIntegrity.ts';
import concepts from './benchmarkConcepts.ts';
import gallery from './benchmarkGallery.ts';
import shed from './benchmarkShed.ts';
import found from './benchmarkFound.ts';
import { evaluate, requestNexus } from './benchmarkRunner.ts';
import { localCapture, NEXUS_MODEL, stress } from './benchmarkStress.ts';
import { inferIntent } from './thinkingModes.ts';

const conversational = [...stress, gallery, shed, found];
const scenarios = [messy, ideas, integrity, visual, speed, memory];
const args = process.argv.slice(2);
const live = args.includes('--live');
const local = args.includes('--local');
if (local && live) throw new Error('Choose either --local or --live');
const ids = args.filter(arg => arg !== '--live' && arg !== '--local')
  .flatMap(arg => arg === 'stress' ? stress.map(s => s.id) : [arg]);
const all = [...scenarios, concepts, ...conversational];
if (ids.some(id => !all.some(s => s.id === id))) throw new Error('Unknown benchmark');
const selected = ids.length ? all.filter(s => ids.includes(s.id)) : scenarios;
if (local && selected.some(s => !conversational.includes(s))) throw new Error('--local requires gallery, shed, found, stress or one of its cases');
const turns = selected.reduce((count, s) => count + s.turns.length, 0);
console.error(local ? `Local interpreter: ${turns} turns, no upstream requests.` :
  `${live ? 'Live Nexus' : 'Offline plan only'}: ${turns} turns, up to ${turns * 2} upstream requests including format retries.`);
for (const scenario of selected) {
  if (!live && !local) {
    console.log(JSON.stringify({ id: scenario.id, turns: scenario.turns }));
    continue;
  }
  let turn = 0;
  try {
    const report = await evaluate(scenario, (request, preview) => {
      console.error(`${scenario.id}: ${++turn}/${scenario.turns.length}`);
      if (conversational.includes(scenario)) {
        const mode = inferIntent(request.text);
        if (mode !== 'listen') request.mode = mode;
      }
      if (local) return localCapture(request);
      return requestNexus(request, preview);
    }, local ? 'local' : NEXUS_MODEL);
    const latency = latencyStats(report.timings);
    const firstPreview = latencyStats(report.firstPreviewMs.filter(value => value !== null));
    const noPreview = report.timings.length - firstPreview.count;
    console.log(JSON.stringify({ ...report, turns: scenario.turns, latency, firstPreview, noPreview }));
    const failed = Object.keys(report.checks).filter(key => !report.checks[key]);
    if (failed.length) {
      console.error(`${scenario.id} failed: ${failed.join(', ')}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`${scenario.id} stopped at turn ${turn}: ${error instanceof Error ? error.message : 'request failed'}`);
    process.exitCode = 2;
    break;
  }
}
