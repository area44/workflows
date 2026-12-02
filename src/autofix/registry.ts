import type { LanguageProvider, ToolAdapter } from "@/autofix/types";

import { JavaScriptLanguageProvider } from "@/autofix/providers/javascript";
import { PythonLanguageProvider } from "@/autofix/providers/python";
import { RustLanguageProvider } from "@/autofix/providers/rust";

export class AutofixRegistry {
  private providers: Map<string, LanguageProvider> = new Map();
  private standaloneAdapters: Map<string, ToolAdapter> = new Map();

  public registerProvider(provider: LanguageProvider): void {
    this.providers.set(provider.id, provider);
  }

  public getProvider(id: string): LanguageProvider | undefined {
    return this.providers.get(id);
  }

  public getProviders(): LanguageProvider[] {
    return Array.from(this.providers.values());
  }

  public registerAdapter(adapter: ToolAdapter): void {
    this.standaloneAdapters.set(adapter.id, adapter);
  }

  public getAdapter(id: string): ToolAdapter | undefined {
    return this.standaloneAdapters.get(id);
  }

  public getStandaloneAdapters(): ToolAdapter[] {
    return Array.from(this.standaloneAdapters.values());
  }

  public clear(): void {
    this.providers.clear();
    this.standaloneAdapters.clear();
  }
}

export function createDefaultRegistry(): AutofixRegistry {
  const registry = new AutofixRegistry();
  // Python provider with Ruff default toolchain
  registry.registerProvider(new PythonLanguageProvider());
  // JavaScript/TypeScript provider with hybrid detection
  registry.registerProvider(new JavaScriptLanguageProvider());
  // Rust provider with Cargo lockfile synchronization
  registry.registerProvider(new RustLanguageProvider());
  return registry;
}

export const defaultRegistry = createDefaultRegistry();
