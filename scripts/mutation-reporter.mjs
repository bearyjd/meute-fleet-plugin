import { writeFileSync } from "node:fs";

export default class MutationReporter {
  onTestRunEnd(modules, unhandledErrors, reason) {
    const failedTests = [];
    let incomplete = modules.length === 0;
    for (const module of modules) {
      const state = module.state();
      incomplete ||= state === "queued" || state === "pending" || module.errors().length > 0;
      for (const suite of module.children.allSuites()) {
        incomplete ||= suite.errors().length > 0;
      }
      for (const test of module.children.allTests()) {
        const testState = test.result().state;
        incomplete ||= testState === "pending";
        if (testState === "failed") failedTests.push(test.fullName);
      }
    }

    writeFileSync("mutation-result.json", JSON.stringify({
      reason,
      incomplete,
      unhandledErrorCount: unhandledErrors.length,
      unhandledErrorMessages: unhandledErrors.map((error) => error.message),
      moduleCount: modules.length,
      failedTests,
    }));
  }
}
