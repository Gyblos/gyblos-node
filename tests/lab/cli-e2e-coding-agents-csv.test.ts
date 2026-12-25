import {
  denseFileScenarios,
  denseNumber,
  denseRows,
} from '../support/coding-agents/dense-file';

denseFileScenarios(
  'rows.csv',
  denseRows((index) =>
    [1, 2, 3, 4, 5, 6]
      .map((salt) => denseNumber(index, salt))
      .join(',')
      .concat('\n'),
  ),
);
