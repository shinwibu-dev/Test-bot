import { ValidationError } from '../config/errors.js';
import type {
  CommandRegistryLike,
  FeatureModule,
  ModuleId,
  SlashCommandDefinition,
} from './types.js';

export class CommandRegistry implements CommandRegistryLike {
  private readonly commands = new Map<string, SlashCommandDefinition>();

  register(def: SlashCommandDefinition): void {
    const name = def.data.name;
    if (!name || typeof name !== 'string') {
      throw new ValidationError('Slash command definition must have a name.');
    }
    if (this.commands.has(name)) {
      throw new ValidationError(
        `Duplicate slash command registration for "/${name}".`,
      );
    }
    this.commands.set(name, def);
  }

  registerModule(mod: FeatureModule): void {
    for (const cmd of mod.commands) {
      this.register(cmd);
    }
  }

  get(name: string): SlashCommandDefinition | undefined {
    return this.commands.get(name);
  }

  list(): SlashCommandDefinition[] {
    return Array.from(this.commands.values());
  }

  listByModule(moduleId: ModuleId): SlashCommandDefinition[] {
    return this.list().filter((cmd) => cmd.module === moduleId);
  }

  toJSON(): unknown[] {
    return this.list().map((cmd) => cmd.data.toJSON());
  }
}
