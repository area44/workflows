import type { ExecutionEngine } from "@/autofix/engine";
import type { ExecutionTask, LanguageProvider, ProjectContext, ToolAdapter } from "@/autofix/types";

import { CargoAdapter, ClippyAdapter, RustfmtAdapter } from "@/autofix/adapters/rust";
import { collectErrors } from "@/autofix/exec";
import { hasRustProject } from "@/rust-env";

const RUST_SETUP_OUTCOME_VAR = "RUST_SETUP_OUTCOME";

async function runRustProvider(
  context: ProjectContext,
  tasks: ExecutionTask[],
  engine: ExecutionEngine,
): Promise<Error[]> {
  const errors: Error[] = [];

  if (process.env[RUST_SETUP_OUTCOME_VAR] === "failure") {
    errors.push(new Error("Rust toolchain setup failed."));
    return errors;
  }

  if (tasks.length > 0) {
    errors.push(...collectErrors(await engine.executeTasks(tasks)));
  }

  return errors;
}

export class RustLanguageProvider implements LanguageProvider {
  public readonly id = "rust";
  public readonly name = "Rust";
  public readonly executionOrder = 2;

  private cargoAdapter = new CargoAdapter();
  private rustfmtAdapter = new RustfmtAdapter();
  private clippyAdapter = new ClippyAdapter();

  public detect(context: ProjectContext): boolean {
    const rs = context.rust;
    if (rs?.hasSource || rs?.hasProject) {
      return true;
    }
    return hasRustProject(context.cwd);
  }

  public getAdapters(_context: ProjectContext): ToolAdapter[] {
    // Ordered so dependency synchronization (cargo check) runs first, then formatting, then lint
    // autofix — matching the required Rust pipeline order.
    return [this.cargoAdapter, this.rustfmtAdapter, this.clippyAdapter];
  }

  public run(
    context: ProjectContext,
    tasks: ExecutionTask[],
    engine: ExecutionEngine,
  ): Promise<Error[]> {
    return runRustProvider(context, tasks, engine);
  }
}
