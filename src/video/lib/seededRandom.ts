/** 创建可复现的 Mulberry32 随机数生成器，禁止在模板中使用 Math.random。 */
export function mulberry32(seed: number) {
  return function next() {
    let value = (seed += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 将组合 ID 稳定映射成无符号整数种子。 */
export function hashStringToSeed(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 根据组合 ID 创建稳定随机源。 */
export function createSeededRandom(value: string) {
  return mulberry32(hashStringToSeed(value));
}
