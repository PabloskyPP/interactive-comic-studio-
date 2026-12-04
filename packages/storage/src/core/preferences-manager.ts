import type { StorageResult } from "../errors.js";
import type { Preferences, PreferencesPatch, StorageAdapter } from "../types.js";

/** Reader preferences live apart from saves and checkpoints; resetting never touches saves. */
export class PreferencesManager {
  constructor(private readonly adapter: StorageAdapter) {}
  get(): Promise<StorageResult<Preferences>> {
    return this.adapter.getPreferences();
  }
  update(patch: PreferencesPatch): Promise<StorageResult<Preferences>> {
    return this.adapter.updatePreferences(patch);
  }
  reset(): Promise<StorageResult<Preferences>> {
    return this.adapter.resetPreferences();
  }
}
