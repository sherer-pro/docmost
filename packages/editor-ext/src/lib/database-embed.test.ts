import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { generateJSON, generateHTML } from '@tiptap/html';
import { StarterKit } from '@tiptap/starter-kit';
import { DatabaseEmbed } from './database-embed';

const extensions = [StarterKit, DatabaseEmbed];

describe('database embed limit', () => {
  it('defaults legacy blocks and invalid HTML to ten rows', () => {
    expect(
      getSchema(extensions).nodes.databaseEmbed.create().attrs.rowLimit,
    ).toBe(10);
    const node = generateJSON(
      '<div data-type="databaseEmbed" data-row-limit="-9"></div>',
      extensions,
    );
    expect(node.content?.[0].attrs?.rowLimit).toBe(10);
  });
  it('round trips independent settings for links to one database', () => {
    const limits = [5, 10, 25, 50, 'all'];
    const doc = {
      type: 'doc',
      content: limits.map((rowLimit) => ({
        type: 'databaseEmbed',
        attrs: { databaseId: 'db', viewId: 'view', rowLimit },
      })),
    };
    expect(generateJSON(generateHTML(doc, extensions), extensions)).toEqual(
      doc,
    );
  });
});
