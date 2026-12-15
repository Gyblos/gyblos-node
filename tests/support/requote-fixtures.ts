interface Priced {
  label: string;
  nodeId: string;
  quote: {
    offer: {
      prices: { inputAtomicPerMtok: string; outputAtomicPerMtok: string };
    };
  };
}

export const priced = (
  label: string,
  input: string,
  output: string,
): Priced => ({
  label,
  nodeId: 'seller-a',
  quote: {
    offer: {
      prices: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
    },
  },
});

export const ceilings = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '1000000',
};

export const noUnresolved = async () => false;
