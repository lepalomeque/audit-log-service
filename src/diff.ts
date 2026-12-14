export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);

/**
 * Compara dos versiones de un registro y devuelve solo los campos que cambiaron.
 * Los objetos anidados se recorren y se nombran con puntos ("direccion.ciudad");
 * los arreglos se comparan completos.
 */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>, prefix = ''): FieldChange[] {
  const changes: FieldChange[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const key of [...keys].sort()) {
    const field = prefix ? `${prefix}.${key}` : key;
    const a = before[key];
    const b = after[key];

    if (isPlainObject(a) && isPlainObject(b)) {
      changes.push(...diff(a, b, field));
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      changes.push({ field, from: a ?? null, to: b ?? null });
    }
  }
  return changes;
}

/** Oculta valores sensibles para que nunca se guarden en el historial. */
export function redact(changes: FieldChange[], sensitive: string[]): FieldChange[] {
  const hidden = new Set(sensitive.map((f) => f.toLowerCase()));
  return changes.map((c) => {
    const last = c.field.split('.').pop()!.toLowerCase();
    return hidden.has(last) ? { field: c.field, from: '[oculto]', to: '[oculto]' } : c;
  });
}
