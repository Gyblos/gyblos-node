import {
  denseFileScenarios,
  denseNumber,
  denseRows,
} from '../support/coding-agents/dense-file';

denseFileScenarios(
  'drawing.svg',
  `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0\n${denseRows(
    (index) => `L${denseNumber(index, 1)}.5 ${denseNumber(index, 2)}.25\n`,
  )}"/></svg>\n`,
);
