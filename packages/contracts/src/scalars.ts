import { z } from 'zod';

export const decimalIntegerSchema = z.string().regex(/^-?(?:0|[1-9]\d*)$/u);
export const positiveDecimalIntegerSchema = z.string().regex(/^[1-9]\d*$/u);
export const nonNegativeDecimalIntegerSchema = z.string().regex(/^(?:0|[1-9]\d*)$/u);
export const postgresPositiveBigintSchema = positiveDecimalIntegerSchema.refine(
  (value) => BigInt(value) <= 9_223_372_036_854_775_807n,
  'Value exceeds PostgreSQL bigint.',
);
export const postgresNonNegativeBigintSchema = nonNegativeDecimalIntegerSchema.refine(
  (value) => BigInt(value) <= 9_223_372_036_854_775_807n,
  'Value exceeds PostgreSQL bigint.',
);

const iso4217Currencies = new Set(Intl.supportedValuesOf('currency'));
export const iso4217CurrencySchema = z
  .string()
  .regex(/^[A-Za-z]{3}$/u)
  .transform((value) => value.toUpperCase())
  .refine((value) => iso4217Currencies.has(value), 'Currency must be a recognized ISO-4217 code.');
