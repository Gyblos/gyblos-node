import { CodeSquareIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { FUNDING } from '../constants';
import { Icon, Modal, Snippet } from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Button } from './components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { BRAND_NAMES, LANGUAGES } from './constants';
import type { Catalog } from './data';
import { useInteractions } from './interactions';
import { Rates } from './ModelPrice';
import { example } from './view';

const installation = {
  [LANGUAGES.SHELL]: '',
  [LANGUAGES.TYPESCRIPT]: 'npm install openai',
  [LANGUAGES.PYTHON]: 'python -m pip install openai',
};
function FundingNote({ model }: { model: Catalog['data'][number] }) {
  if (model.funding === FUNDING.FREE) return null;
  return (
    <Alert role="note">
      <AlertDescription>
        {model.funding === FUNDING.WELCOME &&
          'This example uses your welcome credit.'}
        {model.funding === FUNDING.CREDITS && (
          <>
            This example spends Gyblos credits. Use an API key with permission
            to spend credits.
            <Rates model={model} />
          </>
        )}
        {model.funding === FUNDING.EXTERNAL && (
          <>
            Use a key with external access. {BRAND_NAMES[model.owned_by]} may
            charge you for this request.
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
export function CodeExample({
  model,
  origin,
}: {
  model: Catalog['data'][number];
  origin: string;
}) {
  const [show, open] = useState(false);
  const activity = useInteractions();

  return (
    <>
      <Button variant="outline" onClick={() => open(true)}>
        <Icon icon={CodeSquareIcon} data-icon="inline-start" />
        Code
      </Button>
      {show && (
        <Modal
          title="Use this model in your app"
          wide
          dismiss={() => open(false)}
          description={
            <>
              Set <code>GYBLOS_API_KEY</code> on your server. This example uses
              a sample message and leaves your conversation out.
            </>
          }
        >
          <FundingNote model={model} />
          <Tabs className="min-w-0 gap-3" defaultValue={LANGUAGES.SHELL}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList aria-label="Example language">
                {Object.values(LANGUAGES).map((item) => (
                  <TabsTrigger key={item} value={item}>
                    {item}
                  </TabsTrigger>
                ))}
              </TabsList>
              <a href="#keys" className="text-primary hover:underline">
                API keys
              </a>
            </div>
            {Object.values(LANGUAGES).map((language) => (
              <TabsContent className="min-w-0" key={language} value={language}>
                <Snippet
                  onCopied={() => activity?.copy(language)}
                  text={example(origin, model.id, language)}
                  label={language}
                />
                {installation[language] && (
                  <p className="mt-3 text-[13px]">
                    Install the SDK with <code>{installation[language]}</code>
                  </p>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </Modal>
      )}
    </>
  );
}
