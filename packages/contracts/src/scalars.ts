import { z } from 'zod';

export const decimalIntegerSchema = z.string().regex(/^-?(?:0|[1-9]\d*)$/u);
export const positiveDecimalIntegerSchema = z.string().regex(/^[1-9]\d*$/u);
export const nonNegativeDecimalIntegerSchema = z.string().regex(/^(?:0|[1-9]\d*)$/u);
export const postgresPositiveBigintPattern =
  '^(?:[1-9][0-9]{0,17}|[1-8][0-9]{18}|9[0-1][0-9]{17}|92[0-1][0-9]{16}|922[0-2][0-9]{15}|9223[0-2][0-9]{14}|92233[0-6][0-9]{13}|922337[0-1][0-9]{12}|92233720[0-2][0-9]{10}|922337203[0-5][0-9]{9}|9223372036[0-7][0-9]{8}|92233720368[0-4][0-9]{7}|922337203685[0-3][0-9]{6}|9223372036854[0-6][0-9]{5}|92233720368547[0-6][0-9]{4}|922337203685477[0-4][0-9]{3}|9223372036854775[0-7][0-9]{2}|922337203685477580[0-6]|9223372036854775807)$';
export const postgresPositiveBigintSchema = z
  .string()
  .regex(
    new RegExp(postgresPositiveBigintPattern, 'u'),
    'Value must fit a positive PostgreSQL bigint.',
  );
export const postgresNonNegativeBigintSchema = nonNegativeDecimalIntegerSchema.refine(
  (value) => BigInt(value) <= 9_223_372_036_854_775_807n,
  'Value exceeds PostgreSQL bigint.',
);

export const iso4217CurrencyCodes = Object.freeze(Intl.supportedValuesOf('currency'));
const iso4217Currencies = new Set(iso4217CurrencyCodes);
export const iso4217CurrencySchema = z
  .string()
  .regex(/^[A-Za-z]{3}$/u)
  .transform((value) => value.toUpperCase())
  .refine((value) => iso4217Currencies.has(value), 'Currency must be a recognized ISO-4217 code.');
