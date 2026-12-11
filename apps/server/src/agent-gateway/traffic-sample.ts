export type TrafficSample = {
  generation: bigint;
  kernelInstanceId: string;
  sequence: bigint;
};

const MAX_SQLITE_INTEGER = 9223372036854775807n;

function positiveInteger(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) return null;
  const result = BigInt(value);
  return result <= MAX_SQLITE_INTEGER ? result : null;
}

// undefined 表示旧协议快照，null 表示声明了元数据但无效。
export function parseTrafficSample(value: unknown): TrafficSample | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const generation = positiveInteger(input.generation);
  const sequence = positiveInteger(input.sequence);
  const kernelInstanceId = input.kernelInstanceId;
  if (!generation || !sequence || typeof kernelInstanceId !== 'string' || !/^[A-Z2-7]{1,64}$/.test(kernelInstanceId)) return null;
  return { generation, sequence, kernelInstanceId };
}

export function decodeTrafficSampleHeader(header: string | string[] | undefined): unknown {
  if (header === undefined) return undefined;
  if (typeof header !== 'string' || header.length > 104) return null;
  const parts = header.split('.');
  if (parts.length !== 3) return null;
  const [generation, sequence, kernelInstanceId] = parts;
  return { generation, sequence, kernelInstanceId };
}
