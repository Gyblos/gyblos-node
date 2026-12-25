import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  CHAT_FORMATS,
  FIELD_USES,
  REQUEST_FIELDS,
  type FieldRule,
} from '@gyblos/buyer/chat-fields';

const PAGE = join(
  import.meta.dirname,
  '../apps/docs/content/docs/buyers/use-from-code',
);
const LOCALES = [
  {
    file: `${PAGE}.mdx`,
    section: '[#request-fields]',
    except: 'Refused except',
    options: '[#options-and-errors]',
    here: 'Honored on your computer',
    uses: {
      [FIELD_USES.HONORED]: 'Honored',
      [FIELD_USES.PREFERRED]: 'Applied when the seller can',
      [FIELD_USES.REQUIRED]: 'Needs a seller that applies it',
      [FIELD_USES.NO_EFFECT]: 'No effect',
      [FIELD_USES.NOT_APPLIED]: 'Not applied',
      [FIELD_USES.REFUSED]: 'Refused',
    },
  },
  {
    file: `${PAGE}.es.mdx`,
    section: '[#campos-de-la-solicitud]',
    except: 'Se rechaza salvo',
    options: '[#opciones-y-errores]',
    here: 'en tu equipo',
    uses: {
      [FIELD_USES.HONORED]: 'Se respeta',
      [FIELD_USES.PREFERRED]: 'Se aplica si el vendedor puede',
      [FIELD_USES.REQUIRED]: 'Necesita un vendedor que lo aplique',
      [FIELD_USES.NO_EFFECT]: 'Sin efecto',
      [FIELD_USES.NOT_APPLIED]: 'No se aplica',
      [FIELD_USES.REFUSED]: 'Se rechaza',
    },
  },
] as const;

for (const { file, section, except, uses } of LOCALES)
  void test(`the docs list every request field as the code treats it: ${section}`, async () => {
    const cell = (rule: FieldRule | undefined) => {
      if (!rule) return '-';
      const [accepted] = rule.accepts ?? [];
      return rule.use === FIELD_USES.REFUSED && accepted !== undefined
        ? `${except} \`${JSON.stringify(accepted)}\``
        : uses[rule.use];
    };
    const text = (await readFile(file, 'utf8')).split(section)[1] ?? '';
    const rows = text
      .split('\n## ')[0]!
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((column) => column.trim()),
      );
    assert.deepEqual(
      rows,
      Object.entries(REQUEST_FIELDS).map(([name, formats]) => [
        `\`${name}\``,
        ...Object.values(CHAT_FORMATS).map((format) => cell(formats[format])),
      ]),
    );
  });

for (const { file, options, here } of LOCALES)
  void test(`the docs name as honored on the computer only fields the code honors: ${options}`, async () => {
    const text = (await readFile(file, 'utf8')).split(options)[1] ?? '';
    const rows = text
      .split('\n')
      .filter((line) => line.startsWith('|') && line.includes(here));
    assert.ok(rows.length > 0);
    for (const row of rows) {
      const names = [...row.matchAll(/`([^`]+)`/g)].map(([, name]) => name);
      assert.ok(names.length > 0, row);
      for (const name of names) {
        const field = Object.entries(REQUEST_FIELDS).find(
          ([known]) => known === name,
        );
        assert.ok(
          Object.values(field?.[1] ?? {}).some(
            (rule) => rule.use === FIELD_USES.HONORED,
          ),
          row,
        );
      }
    }
  });
