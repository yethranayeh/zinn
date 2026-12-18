import { z } from "zod";

import { commandInputSchema, inputOptionsSchema, invocation } from "./input.js";
import { commandResultSchema, resultReferenceSchema } from "./results.js";
import { commandEffectsSchema, commandConfirmationSchema } from "./types.js";
import { views } from "./views.js";

export const jsonValueSchema = z.json();

const viewRank = z.number().int().nonnegative();
const viewItemSchema = z.strictObject({
  role: z.string(),
  rank: viewRank,
  label: z.string().optional(),
});
const viewSectionSchema = z.strictObject({
  id: z.string(),
  rank: viewRank,
  heading: z.string().optional(),
  short: z.enum(["firstParagraph", "keys", "countAndLatest"]).optional(),
  items: z.array(viewItemSchema).optional(),
  onRequest: z.boolean().optional(),
});
const relationWordsSchema = z.strictObject({ outgoing: z.string(), incoming: z.string() });
const priorityWordsSchema = z.strictObject({ word: z.string(), initial: z.string() });
const claimHolderGlyphSchema = z.strictObject({ glyph: z.string(), words: z.string() });

const viewsSchema = z.strictObject({
  version: z.literal(views.version),
  taskDetail: z.strictObject({ sections: z.array(viewSectionSchema).min(1) }),
  taskRow: z.strictObject({ items: z.array(viewItemSchema).min(1) }),
  words: z.strictObject({
    relations: z.strictObject({
      dependency: relationWordsSchema,
      subtask: relationWordsSchema,
      duplicate: relationWordsSchema,
      related: z.string(),
    }),
    priorities: z.strictObject({
      urgent: priorityWordsSchema,
      high: priorityWordsSchema,
      medium: priorityWordsSchema,
      low: priorityWordsSchema,
    }),
  }),
  glyphs: z.strictObject({
    claimHolder: z.strictObject({
      thisSession: claimHolderGlyphSchema,
      otherHolder: claimHolderGlyphSchema,
      unknownOwnership: claimHolderGlyphSchema,
    }),
  }),
});

export const capabilitiesSchema = z.strictObject({
  manifestVersion: z.literal(1),
  cli: z.strictObject({ name: z.string(), version: z.string() }),
  invocation: z.strictObject({
    routerOptions: inputOptionsSchema,
    routerOptionPlacement: z.literal(invocation.routerOptionPlacement),
    optionSeparator: z.literal(invocation.optionSeparator),
    literalOptionValue: z.literal(invocation.literalOptionValue),
    singularOptions: z.literal(invocation.singularOptions),
    jsonFailure: z.literal(invocation.jsonFailure),
    jsonSuccessDiagnostics: z.literal(invocation.jsonSuccessDiagnostics),
    canonicalArgv: z.tuple([
      z.literal(invocation.canonicalArgv[0]),
      z.literal(invocation.canonicalArgv[1]),
      z.literal(invocation.canonicalArgv[2]),
      z.literal(invocation.canonicalArgv[3]),
      z.literal(invocation.canonicalArgv[4]),
    ]),
    fieldSelection: z.strictObject({
      option: z.literal(invocation.fieldSelection.option),
      requires: z.literal(invocation.fieldSelection.requires),
      value: z.literal(invocation.fieldSelection.value),
      keys: z.literal(invocation.fieldSelection.keys),
      order: z.literal(invocation.fieldSelection.order),
      nullResult: z.literal(invocation.fieldSelection.nullResult),
      unknownName: z.literal(invocation.fieldSelection.unknownName),
      unsupportedResult: z.literal(invocation.fieldSelection.unsupportedResult),
      canonicalArgv: z.literal(invocation.fieldSelection.canonicalArgv),
      validation: z.literal(invocation.fieldSelection.validation),
    }),
    version: z.strictObject({
      spellings: z.array(z.string()),
      placement: z.literal(invocation.version.placement),
      stdout: z.literal("text"),
      exitCode: z.literal(0),
    }),
    help: z.strictObject({
      spellings: z.array(z.string()),
      stdout: z.literal("text"),
      exitCode: z.literal(0),
      precedence: z.literal(invocation.help.precedence),
      scansRouterOptionsFirst: z.literal(true),
    }),
  }),
  commands: z
    .array(
      z.strictObject({
        path: z.array(z.string()).min(1),
        aliases: z.array(z.array(z.string()).min(1)),
        summary: z.string(),
        input: commandInputSchema,
        effects: commandEffectsSchema,
        confirmation: commandConfirmationSchema,
        results: z.array(commandResultSchema).min(1).readonly(),
      }),
    )
    .min(1),
  error: z.strictObject({
    schemaRef: resultReferenceSchema,
    exitCode: z.literal(1),
    stream: z.literal("stderr"),
  }),
  views: viewsSchema,
  schemas: z.strictObject({
    $schema: z.literal("http://json-schema.org/draft-07/schema#"),
    // Schema documents contain JSON values rather than another manifest instance.
    definitions: z.record(z.string(), z.record(z.string(), jsonValueSchema)),
  }),
});
