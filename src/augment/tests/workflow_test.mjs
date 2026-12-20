import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createPackageVitestAdapter } from "../typescript/package_vitest_adapter.mjs";
import { runCoverageModelBacked } from "../typescript/run/workflow.mjs";
import { projectFixture, scriptedModel } from "./typescript_fixture.mjs";

const nodeModules = process.env.ARTIFACT_TEST_NODE_MODULES;
const packages = [{ name: "root", cwd: ".", coverageProvider: "istanbul" }];

for (const scenario of [
  "direct", "initial_context", "repair", "repair_context", "partial",
  "continuation", "transport_retry", "budget",
]) {
  test(`real Vitest workflow: ${scenario}`, { skip: !nodeModules }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-augment-ts-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { project, input } = projectFixture(root, nodeModules);
    const adapter = createPackageVitestAdapter({
      packages, launcher: [process.execPath, path.join(nodeModules, "vitest/vitest.mjs")],
    });
    const conversations = [];
    const envFile = path.join(root, "model.env");
    fs.writeFileSync(envFile, "OPENAI_API_KEY=fixture-not-a-real-key\n");
    // Copied source must stay outside coverage-excluded build directory names.
    const options = {
      baseInputFile: input, outRoot: path.join(root, "results"), runId: "smoke", envFile,
      testPackages: packages, ...adapter, rounds: 2, timeoutSeconds: 15,
      repairContextRequests: 1,
      timeBudgetSeconds: scenario === "budget" ? 0.000001 : 0,
      completeModel: scriptedModel(scenario, conversations),
    };
    const { runDir, rows } = await runCoverageModelBacked(options);
    const progress = JSON.parse(fs.readFileSync(path.join(runDir, "progress.json")));
    assert.equal(fs.existsSync(path.join(runDir, "summary.json")), false);
    for (const key of ["accepted_count", "status_counts", "completed_rounds"]) {
      assert.equal(key in progress, false);
    }
    assert.equal(fs.existsSync(path.join(runDir, "workspaces")), false);
    assert.deepEqual(fs.readdirSync(path.join(project, "test")), ["seed.test.ts"]);
    if (scenario === "budget") {
      assert.equal(progress.stop_reason, "time_budget");
      assert.equal(conversations.length, 0);
    } else {
      assert.equal(rows.at(-1).status, "accepted", JSON.stringify(rows));
      for (const row of rows.filter(row => row.status === "accepted")) {
        for (const unit of row.accepted_units) {
          assert.equal(fs.existsSync(unit.accepted_file_snapshot), true);
        }
      }
      if (scenario === "continuation") {
        assert.ok(rows[0].passes.length >= 2);
        assert.ok(rows[0].passes.length <= 3);
      }
      if (scenario === "repair" || scenario === "repair_context") {
        const repairDir = path.join(runDir, "records/iteration-001/sample/repair");
        assert.equal(fs.existsSync(path.join(repairDir, "feedback.md")), true);
        assert.equal(fs.existsSync(path.join(repairDir, "proposal.json")), true);
        assert.equal(fs.existsSync(path.join(repairDir, "decision.json")), true);
        assert.ok(fs.readdirSync(repairDir).some(file => /^response-\d+\.raw\.json$/u.test(file)));
        assert.equal(fs.existsSync(`${repairDir}-001`), false);
      }
      if (scenario === "transport_retry") {
        assert.equal(rows[0].status, "model_failed");
        assert.equal(rows[0].objective_id, rows[1].objective_id);
      }
      if (scenario.includes("context")) {
        assert.ok(conversations.slice(1).some(messages => JSON.stringify(messages).includes("export const expected")));
      }
    }
    assert.equal(progress.checkpoints.at(-1).round, rows.length);
    await assert.rejects(runCoverageModelBacked(options), { code: "EEXIST" });
  });
}

/** Cover only the `true` path in round 1; fail once on the first later call if asked. */
function lateModel(conversations, failOnReturn) {
  let failed = false;
  return async ({ messages }) => {
    conversations.push(structuredClone(messages));
    const prompt = messages[0].content;
    const namespace = prompt.match(/"vitest_namespace": "([^"]+)"/u)[1];
    const loader = prompt.match(/"target_loader": "([^"]+)"/u)[1];
    const suffix = [...messages.filter(m => m.role === "user").flatMap(m =>
      [...m.content.matchAll(/"test_name_suffix": "([^"]+)"/gu)].map(x => x[1]),
    )].at(-1);
    const firstRound = suffix.startsWith("_round_001");
    if (!firstRound && failOnReturn && !failed) {
      failed = true;
      throw new Error("temporary model transport error");
    }
    const body = firstRound
      ? `${namespace}.expect(target.choose(true)).toBe("yes");`
      : `${namespace}.expect(target.choose(false)).toBe("no");`;
    const response = { action: "propose_test", suite_id: "suite-001", test_units: [{
      label: "paths", test_name: `paths${suffix}`,
      append_code: `${namespace}.it("paths${suffix}", async () => { const target = await ${loader}(); ${body} });`,
      oracle: "return value", mocking_strategy: "none",
    }] };
    return { choices: [{ message: { content: JSON.stringify(response) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  };
}

for (const [queueSweeps, failOnReturn, sweeps] of [
  [1, false, [1]], [2, false, [1, 2]], [0, false, [1, 2]], [2, true, [1, 2, 2]],
]) {
  test(`queue sweeps ${queueSweeps} revisit residual targets${failOnReturn ? " after a model failure" : ""}`,
    { skip: !nodeModules }, async (t) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-augment-ts-"));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const { input } = projectFixture(root, nodeModules);
      const adapter = createPackageVitestAdapter({
        packages, launcher: [process.execPath, path.join(nodeModules, "vitest/vitest.mjs")],
      });
      const envFile = path.join(root, "model.env");
      fs.writeFileSync(envFile, "OPENAI_API_KEY=fixture-not-a-real-key\n");
      const { runDir, rows } = await runCoverageModelBacked({
        baseInputFile: input, outRoot: path.join(root, "results"), runId: "sweeps", envFile,
        testPackages: packages, ...adapter, rounds: 5, timeoutSeconds: 15, queueSweeps,
        completeModel: lateModel([], failOnReturn),
      });
      const progress = JSON.parse(fs.readFileSync(path.join(runDir, "progress.json")));
      assert.equal(progress.stop_reason, "target_queue_exhausted", JSON.stringify(rows));
      assert.deepEqual(rows.map(row => row.queue_sweep), sweeps);
      if (queueSweeps !== 1) {
        assert.equal(rows.at(-1).objective_id, rows[0].objective_id);
        assert.equal(rows.at(-1).status, "accepted", JSON.stringify(rows));
      }
      if (failOnReturn) assert.equal(rows[1].status, "model_failed");
    });
}

test("invalid LLM_EXTRA_BODY is rejected before any work", { skip: !nodeModules }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-augment-ts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { input } = projectFixture(root, nodeModules);
  const envFile = path.join(root, "model.env");
  fs.writeFileSync(envFile, "OPENAI_API_KEY=fixture-not-a-real-key\nLLM_EXTRA_BODY={\n");
  const outRoot = path.join(root, "results");
  await assert.rejects(runCoverageModelBacked({
    baseInputFile: input, outRoot, runId: "smoke", envFile, testPackages: packages,
    validateGeneratedTest: () => {}, measureTestFileCoverage: () => {},
    completeModel: () => { throw new Error("model must not be called"); },
  }), /LLM_EXTRA_BODY is not valid JSON/u);
  assert.equal(fs.existsSync(outRoot), false);
});

test("negative queue sweeps are rejected before any work", async () => {
  await assert.rejects(runCoverageModelBacked({
    baseInputFile: "unused", outRoot: "unused", testPackages: packages,
    validateGeneratedTest: () => {}, measureTestFileCoverage: () => {}, queueSweeps: -1,
  }), /queue sweeps/u);
});
