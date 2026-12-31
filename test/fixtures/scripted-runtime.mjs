/**
 * Stands in for a CLI, with no login and no model. Each turn plays the next script, and a step does
 * what a misled model might try: `say` writes text, `call` calls a tool, `foreign` reports a tool
 * that is not ours, `fail` ends the turn, `crash` throws, `hang` waits to be stopped, and `wait` pauses for so many
 * milliseconds, as a model does between a tool's result and its next words. `think`, `retry` and `usage` report what a
 * runtime says about its model, and `run` calls a function, such as one that moves a test's clock.
 */
export class ScriptedRuntime {
  constructor(scripts, { id = 'scripted', name = 'Scripted', ready = true, problem = null, method = 'subscription', plan = 'test', models } = {}) {
    if (models) { this.modelsAsked = 0; this.models = async () => { this.modelsAsked += 1; if (models instanceof Error) throw models; return models; }; }
    this.id = id;
    this.name = name;
    this.ready = ready;
    this.problem = problem;
    this.method = method;
    this.plan = plan;
    this.scripts = scripts;
    this.inputs = [];
    this.results = [];
    this.stopped = 0;
    this.finished = 0;
  }

  async status() {
    return { id: this.id, name: this.name, provider: 'Scripted', dataUrl: 'https://example.com/data', ready: this.ready, version: '1.0.0', method: this.method, plan: this.plan, versionChecked: true, problem: this.problem };
  }

  async *turn(input, signal) {
    this.inputs.push(input);
    signal.addEventListener('abort', () => { this.stopped += 1; }, { once: true });
    for (const step of this.scripts.shift() ?? []) {
      if (signal.aborted) return;
      if (step.wait) await new Promise(resolve => setTimeout(resolve, step.wait));
      if (signal.aborted) return;
      if (step.run) step.run();
      if (step.think) yield { type: 'thinking' };
      if (step.retry) yield { type: 'retrying', ...step.retry };
      if (step.usage) yield { type: 'usage', ...step.usage };
      if (step.say) yield { type: 'text', text: step.say };
      if (step.call) this.results.push(await input.callTool(step.call.name, step.call.args));
      if (step.foreign) yield { type: 'foreign_tool', name: step.foreign };
      if (step.fail) yield { type: 'failed', code: step.fail, message: `Scripted ${step.fail}.` };
      if (step.crash) throw new Error('private-crash-detail');
      if (step.hang) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    }
    this.finished += 1;
  }
}
