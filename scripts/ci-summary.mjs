// Writes a package's test results and coverage as Markdown to the GitHub Actions job summary
// (GITHUB_STEP_SUMMARY), or to stdout when run locally. Run it from the package directory (api/ or ui/);
// file paths are shown relative to it.
//
// Usage: node ../scripts/ci-summary.mjs <vitest-json-results> <coverage-summary.json> <title>
//   <title> is "API" or "UI"; the artifact with the full report is named "<title lowercased>-test-results".
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [resultsPath = 'test-results/results.json', coveragePath = 'coverage/coverage-summary.json', title = 'API'] = process.argv.slice(2);
const artifact = `${title.toLowerCase()}-test-results`;
const lines = [];
const out = (line = '') => lines.push(line);
const relative = (file) => path.relative(process.cwd(), file).replace(/\\/g, '/');
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

out(`## ${title} test results`);
out();

if (!existsSync(resultsPath)) {
  out('No test results were produced: the test run did not start or crashed before reporting. See the step log.');
} else {
  const results = JSON.parse(readFileSync(resultsPath, 'utf8'));
  const tests = results.testResults.flatMap((file) => file.assertionResults.map((test) => ({ ...test, file: relative(file.name) })));
  const knownDefects = tests.filter((test) => test.status === 'passed' && test.title.startsWith('KNOWN DEFECT'));
  const passed = tests.filter((test) => test.status === 'passed').length - knownDefects.length;
  const failed = tests.filter((test) => test.status === 'failed');
  const skipped = tests.filter((test) => ['skipped', 'pending', 'todo'].includes(test.status)).length;
  const failedFiles = results.testResults.filter((file) => file.status === 'failed' && file.assertionResults.every((test) => test.status !== 'failed'));
  const duration = Math.max(...results.testResults.map((file) => file.endTime)) - results.startTime;

  out(failed.length || failedFiles.length || !results.success ? '**Result: FAILED**' : '**Result: all tests passed**');
  out();
  out('| Passed | Failed | Known defects (expected failures) | Skipped | Test files | Duration |');
  out('| ---: | ---: | ---: | ---: | ---: | ---: |');
  out(`| ${passed} | ${failed.length} | ${knownDefects.length} | ${skipped} | ${results.numTotalTestSuites ? results.testResults.length : 0} | ${seconds(duration)} |`);
  out();

  if (failed.length) {
    out('### Failed tests');
    out();
    for (const test of failed) {
      out(`<details><summary><code>${test.file}</code> &rsaquo; ${test.fullName}</summary>`);
      out();
      out('```');
      const message = (test.failureMessages.join('\n') || 'No failure message').split('\n').filter((line) => !line.includes('node_modules'));
      out(message.slice(0, 30).join('\n'));
      out('```');
      out('</details>');
      out();
    }
  }
  for (const file of failedFiles) {
    out(`**Test file failed to run:** \`${relative(file.name)}\``);
    out();
    out('```');
    out(String(file.message || 'No message').split('\n').slice(0, 30).join('\n'));
    out('```');
    out();
  }

  if (knownDefects.length) {
    out('### Known defects');
    out();
    out('These tests describe correct behavior that the code does not have yet (`it.fails`). See PROGRESS.md.');
    out();
    for (const test of knownDefects) out(`- \`${test.file}\`: ${test.title.replace(/^KNOWN DEFECT:\s*/, '')}`);
    out();
  }

  out('<details><summary>Results by test file</summary>');
  out();
  out('| Test file | Passed | Failed | Duration |');
  out('| --- | ---: | ---: | ---: |');
  for (const file of [...results.testResults].sort((a, b) => a.name.localeCompare(b.name))) {
    const filePassed = file.assertionResults.filter((test) => test.status === 'passed').length;
    const fileFailed = file.assertionResults.filter((test) => test.status === 'failed').length;
    const mark = file.status === 'failed' ? '❌' : '✅';
    out(`| ${mark} \`${relative(file.name)}\` | ${filePassed} | ${fileFailed} | ${seconds(file.endTime - file.startTime)} |`);
  }
  out();
  out('</details>');
  out();
}

out(`## ${title} coverage`);
out();
if (!existsSync(coveragePath)) {
  out('No coverage report was produced. See the step log.');
} else {
  const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'));
  const metrics = ['lines', 'statements', 'functions', 'branches'];
  const cell = (entry) => `${entry.pct}%${entry.pct < 100 ? ' ❌' : ''} (${entry.covered}/${entry.total})`;
  const below = metrics.filter((metric) => coverage.total[metric].pct < 100);
  out(below.length ? `**Below the required 100%:** ${below.join(', ')}` : '**All four metrics are at the required 100%.**');
  out();
  out('| | Lines | Statements | Functions | Branches |');
  out('| --- | ---: | ---: | ---: | ---: |');
  out(`| **Total** | ${metrics.map((metric) => cell(coverage.total[metric])).join(' | ')} |`);
  const files = Object.entries(coverage).filter(([key]) => key !== 'total');
  const incomplete = files.filter(([, entry]) => metrics.some((metric) => entry[metric].pct < 100));
  for (const [file, entry] of incomplete) {
    out(`| \`${relative(file)}\` | ${metrics.map((metric) => cell(entry[metric])).join(' | ')} |`);
  }
  out();
  out(`${files.length} source files measured${incomplete.length ? `; ${incomplete.length} below 100% are listed above` : ''}. The full HTML report is in the \`${artifact}\` artifact.`);
}

const markdown = `${lines.join('\n')}\n`;
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
else process.stdout.write(markdown);
