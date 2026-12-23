import { offerCount, type CatalogGroup } from './catalog-filters';
import { DataCell, TableRow } from './DataTable';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { contextRange, publisherName } from './model-menu-groups';
import { LISTED_FEE, usdPerMtok } from './model-price';
import { modelTitle } from './model-title';
import { ScrollTable } from './ScrollTable';
import { lowestRate } from './SellerStrategies';
import { Button } from './UI';

const rate = (value: number | undefined) =>
  value === undefined ? '—' : value === 0 ? 'Free' : usdPerMtok(value);

export function CompareModels({
  groups,
  close,
}: {
  groups: readonly CatalogGroup[];
  close(): void;
}) {
  const facts = [
    {
      label: 'Input / 1M',
      value: ({ offers }: CatalogGroup) => rate(lowestRate(offers)?.input),
    },
    {
      label: 'Output / 1M',
      value: ({ offers }: CatalogGroup) => rate(lowestRate(offers)?.output),
    },
    {
      label: 'Context',
      value: ({ offers }: CatalogGroup) => contextRange(offers),
    },
    {
      label: 'Lab',
      value: ({ offers }: CatalogGroup) => publisherName(offers[0]),
    },
    {
      label: 'Offers',
      value: (group: CatalogGroup) => String(offerCount(group)),
    },
  ];
  const headings = ['Model', ...groups.map(({ name }) => modelTitle(name))];
  return (
    <Modal title="Compare models" size="lg" close={close}>
      <p className="ui-help-text">
        Lowest combined input and output rates from one offer per model,{' '}
        {LISTED_FEE}.
      </p>
      <ScrollTable
        caption="Compare models"
        regionLabel="Model comparison"
        headings={headings}
        resetKey={headings.join(',')}
      >
        {facts.map(({ label, value }) => (
          <TableRow key={label}>
            <th scope="row">{label}</th>
            {groups.map((group) => (
              <DataCell key={group.name} label={modelTitle(group.name)}>
                {value(group)}
              </DataCell>
            ))}
          </TableRow>
        ))}
      </ScrollTable>
      <FormActions>
        <Button onClick={close}>Back to models</Button>
      </FormActions>
    </Modal>
  );
}
