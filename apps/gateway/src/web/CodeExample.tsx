import { CodeSquareIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { FUNDING, PROVIDERS } from '../constants';
import { Copy, Icon, Modal } from './common';
import { BRAND_NAMES, LANGUAGES, type Language } from './constants';
import type { Catalog } from './data';
import { example } from './view';

const installation = {
  [LANGUAGES.SHELL]: '',
  [LANGUAGES.TYPESCRIPT]: 'npm install openai',
  [LANGUAGES.PYTHON]: 'python -m pip install openai',
};
export function CodeExample({
  model,
  origin,
}: {
  model: Catalog['data'][number];
  origin: string;
}) {
  const [show, open] = useState(false);
  const [language, select] = useState<Language>(LANGUAGES.SHELL);
  const snippet = example(origin, model.id, language);
  return (
    <>
      <button className="secondary" onClick={() => open(true)}>
        <Icon icon={CodeSquareIcon} />
        Code
      </button>
      {show && (
        <Modal title="Use this model in your app" dismiss={() => open(false)}>
          <p>
            Set <code>GYBLOS_API_KEY</code> on your server. This example uses a
            sample message and leaves your conversation out.
          </p>
          {model.funding === FUNDING.WELCOME && (
            <p>This example uses your welcome credit.</p>
          )}
          {model.owned_by !== PROVIDERS.GYBLOS && (
            <p>
              Use a key with external access. {BRAND_NAMES[model.owned_by]} may
              charge you for this request.
            </p>
          )}
          <div className="code-options">
            <div
              className="segmented"
              role="group"
              aria-label="Example language"
            >
              {Object.values(LANGUAGES).map((item) => (
                <button
                  key={item}
                  aria-pressed={language === item}
                  onClick={() => select(item)}
                >
                  {item}
                </button>
              ))}
            </div>
            <a href="#keys" className="text">
              API keys
            </a>
          </div>
          <div className="snippet">
            <div>
              <span>{language}</span>
              <Copy text={snippet} label="Copy example" compact />
            </div>
            <pre>
              <code>{snippet}</code>
            </pre>
          </div>
          {installation[language] && (
            <p className="muted small code-install">
              Install the SDK with <code>{installation[language]}</code>
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
