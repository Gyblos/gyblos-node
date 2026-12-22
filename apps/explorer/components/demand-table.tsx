import { DISPLAY, PAGING } from '../lib/constants';
import { count } from '../lib/format';
import type { CatalogModels } from '../lib/model-catalog';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import type { RangeDays } from '../lib/range';
import { completeDaysText } from '../lib/usage';
import { pagedRows, Pager } from './pager';
import {
  ModelName,
  numberCell,
  prefixedColumn,
  SectionTitle,
  Table,
  td,
} from './ui';

export function DemandTable({
  query,
  demand,
  models,
  days,
}: {
  query: ExplorerQuery;
  demand: [string, number][];
  models: CatalogModels;
  days: RangeDays;
}) {
  const page = pagedRows(query, 'demand', demand, true, {
    requests: ([, requests]) => requests,
  });
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.demand}
        title="Unserved demand"
        meta={completeDaysText(days)}
      />
      <Table
        minWidth={DISPLAY.narrowTable}
        sorting={{ query, table: 'demand' }}
        empty={
          page.total ? null : 'No published unserved demand in this period.'
        }
        head={[
          prefixedColumn('Model', 'model'),
          {
            label: 'Requests',
            right: true,
            sort: 'requests',
            ascendingFirst: true,
          },
        ]}
        footer={
          <Pager
            label="Unserved demand"
            view={tablePager(query, 'demand', page)}
          />
        }
      >
        {page.rows.map(([model, requests]) => (
          <tr key={model} className="border-t border-line">
            <td className={td}>
              <ModelName
                days={query.days}
                modelId={model}
                variant={null}
                quantization={null}
                models={models}
              />
            </td>
            <td className={numberCell}>{count(requests)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
