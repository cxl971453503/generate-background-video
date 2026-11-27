import { z } from "zod";

export const MIN_TEMPO_BPM = 1;
export const MAX_TEMPO_BPM = 400;
export const tempoBpmSchema = z.number().min(MIN_TEMPO_BPM).max(MAX_TEMPO_BPM);

export const tempoUnits = [
  "eighth",
  "quarter",
  "dotted-quarter",
  "half",
] as const;
export const tempoUnitSchema = z.enum(tempoUnits);
export const tempoUnitWholeNotes: Record<(typeof tempoUnits)[number], number> = {
  eighth: 1 / 8,
  quarter: 1 / 4,
  "dotted-quarter": 3 / 8,
  half: 1 / 2,
};
export const tempoUnitLabels: Record<(typeof tempoUnits)[number], string> = {
  eighth: "八分音符",
  quarter: "四分音符",
  "dotted-quarter": "附点四分音符",
  half: "二分音符",
};

export function parseTimeSignature(value: string | null | undefined) {
  const match = value
    ?.trim()
    .match(/^([1-9]\d?)\s*[/／]\s*(1|2|4|8|16|32|64)$/);
  return match
    ? { numerator: Number(match[1]), denominator: Number(match[2]) }
    : null;
}

export const timeSignatureSchema = z
  .string()
  .max(32)
  .refine(
    (value) => parseTimeSignature(value) !== null,
    "请输入拍号，例如 3/4 或 6/8",
  )
  .transform((value) => {
    const { numerator, denominator } = parseTimeSignature(value)!;
    return `${numerator}/${denominator}`;
  });
