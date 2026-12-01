// Generate the object fields inspected by native dictionary encoders and permissive reply
// projections. Nested domain objects are still validated by the server and native Decodable.
interface JSONShape {
  type?: string | string[]; const?: string | number | boolean; enum?: (string | number | boolean)[];
  properties?: Record<string, JSONShape>; required?: string[]; additionalProperties?: unknown;
  anyOf?: JSONShape[]; oneOf?: JSONShape[]; $ref?: string; $defs?: Record<string, JSONShape>;
}
interface Schema {
  type: string;
  toJSONSchema(options: {io:'input'; unrepresentable:'any'}): JSONShape;
}

export interface NativePacketOperation {
  bodySchema?: Schema; body?: Schema; programBody?: Schema; emptySuccess?: boolean;
  response?: Schema; session?: {program:Schema};
}

function objectFields(schema?: Schema): unknown {
  if (!schema) return;
  if (schema.type === 'undefined') return 'empty';
  const root = schema.toJSONSchema({io:'input',unrepresentable:'any'});
  function variants(shape:JSONShape): JSONShape[] {
    if (shape.$ref?.startsWith('#/$defs/')) return variants(root.$defs![shape.$ref.slice(8)]);
    const alternatives = shape.oneOf ?? shape.anyOf;
    return alternatives ? alternatives.flatMap(variants) : [shape];
  }
  function kinds(shape:JSONShape): string[] {
    return variants(shape).flatMap(s => {
      if (s.const !== undefined) return [typeof s.const + '=' + String(s.const)];
      if (s.enum) return s.enum.map(value => typeof value + '=' + String(value));
      return Array.isArray(s.type) ? s.type : [s.type ?? 'any'];
    });
  }
  const choices = variants(root);
  if (!choices.every(s => s.type === 'object')) return;
  return choices.map(s => ({
    required:s.required ?? [],
    fields:Object.fromEntries(Object.entries(s.properties ?? {}).map(([k,v]) => [k,kinds(v)])),
    ...(s.additionalProperties === false ? {strict:true} : {}),
  }));
}

/** Retain root-level required fields, JSON types, literal discriminants and explicit no-content replies. */
export function swiftPacketFields(op: NativePacketOperation, checkReply: boolean) {
  return {
    body:objectFields(op.programBody ?? op.bodySchema ?? op.body),
    reply:checkReply ? objectFields(op.session?.program ?? op.response) : undefined,
    emptySuccess:op.emptySuccess || undefined,
  };
}
