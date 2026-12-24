type ConfigurationProperty = { default?: unknown; type?: unknown; scope?: unknown };
type ConfigurationSection = { properties?: Record<string, ConfigurationProperty> };

function defaultForSchemaType(type: unknown): unknown {
  for (const candidate of Array.isArray(type) ? type : [type]) {
    switch (candidate) {
      case "boolean":
        return false;
      case "integer":
      case "number":
        return 0;
      case "string":
        return "";
      case "array":
        return [];
      case "object":
        return {};
      case "null":
        return null;
    }
  }
  return undefined;
}

export function readConfigurationDefaults(
  contributions: Iterable<unknown>,
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const overrides: Record<string, unknown>[] = [];
  for (const contribution of contributions) {
    const contributes = contribution as
      | {
          configuration?: ConfigurationSection | ConfigurationSection[];
          configurationDefaults?: Record<string, unknown>;
        }
      | undefined;
    const sections = contributes?.configuration;
    for (const section of sections ? [sections].flat() : []) {
      for (const [key, schema] of Object.entries(section.properties ?? {})) {
        if (!schema || typeof schema !== "object") continue;
        if (Object.hasOwn(schema, "default")) {
          defaults[key] = schema.default;
        } else {
          const fallback = defaultForSchemaType(schema.type);
          if (fallback !== undefined) defaults[key] = fallback;
        }
      }
    }
    if (contributes?.configurationDefaults) overrides.push(contributes.configurationDefaults);
  }
  for (const values of overrides) {
    for (const [key, value] of Object.entries(values)) {
      defaults[key] =
        key.startsWith("[") && value && typeof value === "object"
          ? { ...(defaults[key] as Record<string, unknown> | undefined), ...value }
          : value;
    }
  }
  return defaults;
}

export function readMachineScopedConfigurationKeys(
  contributions: Iterable<unknown>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const contribution of contributions) {
    const contributes = contribution as
      | { configuration?: ConfigurationSection | ConfigurationSection[] }
      | undefined;
    const sections = contributes?.configuration;
    for (const section of sections ? [sections].flat() : []) {
      for (const [key, schema] of Object.entries(section.properties ?? {})) {
        if (schema?.scope === "machine" || schema?.scope === "machine-overridable") {
          keys.add(key);
        }
      }
    }
  }
  return keys;
}
