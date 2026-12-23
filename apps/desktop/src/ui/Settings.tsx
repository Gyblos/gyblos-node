// Flat appearance and product information use the shared compact design primitives.
import { useEffect, useState } from 'react';

import { PROMO_CODE } from '@gyblos/protocol/constants';

import {
  PROMO_REASON,
  promoDiscount,
  promoExpiry,
  type PromoReason,
  type PromoState,
} from '../promo-model';
import { Appearance } from './Appearance';
import { BuyerAccount } from './BuyerWelcome';
import { BUTTON_VARIANT } from './constants';
import { setDeveloperMode, useDeveloperMode } from './developer-mode';
import { FormActions, FormField, FormInput } from './Form';
import { Info } from './Icons';
import { setInterfaceFont } from './interface-font';
import { ChoiceMenu, Section } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { PaymentChannelSettings } from './PaymentChannelSettings';
import { WalletKeySection } from './PrivateKey';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, IconButton, PagePanel } from './UI';
import type { X402View } from './useX402';

type SettingsProps = {
  light: boolean;
  onLightChange(light: boolean): void;
  version: string;
  buyer: X402View;
};
export function Settings({
  light,
  onLightChange,
  version,
  buyer,
}: SettingsProps) {
  const [font, setFont] = useState(() =>
    document.documentElement.dataset.font === 'inter'
      ? 'Inter'
      : 'Instrument Sans',
  );
  const [designOpen, setDesignOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  return (
    <PagePanel>
      <BuyerAccount />
      <Section title="Appearance">
        <div className="preview-settings-rows preview-settings-appearance">
          <Appearance
            label="Theme"
            light={light}
            onLightChange={onLightChange}
          />
          <div>
            <span>
              Interface font
              <small className="ui-help-text">
                Choose the typeface for the desktop interface.
              </small>
            </span>
            <ChoiceMenu
              label="Interface font"
              value={font}
              options={['Inter', 'Instrument Sans']}
              onChange={(value) => {
                setInterfaceFont(value);
                setFont(value);
              }}
            />
          </div>
        </div>
      </Section>
      <PolicySettings buyer={buyer} />
      <Section title="About">
        <div className="preview-settings-rows">
          <div>
            <span>Design system</span>
            <Button onClick={() => setDesignOpen(true)}>View controls</Button>
          </div>
          <div>
            <span>About Gyblos</span>
            <Button onClick={() => setAboutOpen(true)}>View details</Button>
          </div>
        </div>
      </Section>
      <MotionPresence>
        {aboutOpen && (
          <Modal
            title="About Gyblos"
            size="sm"
            close={() => setAboutOpen(false)}
          >
            <div className="ui-section">
              <p>Gyblos desktop</p>
              <p className="ui-help-text">Version {version}</p>
              <p className="ui-help-text">Local desktop application</p>
            </div>
          </Modal>
        )}
      </MotionPresence>
      <MotionPresence>
        {designOpen && (
          <DesignDialog font={font} close={() => setDesignOpen(false)} />
        )}
      </MotionPresence>
    </PagePanel>
  );
}

function promoFailure(reason: PromoReason) {
  if (reason === PROMO_REASON.NOT_INITIALIZED)
    return 'Start the buyer once — send a message or open Billing — then try again.';
  if (reason === PROMO_REASON.REJECTED)
    return 'That code was not accepted. Check it and try again.';
  return 'Could not save the promo code.';
}
function PromoCodeSection() {
  const [state, setState] = useState<PromoState | null | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PromoReason | null>(null);
  useEffect(() => {
    const bridge = window.desktopPromo;
    if (!bridge) {
      setState(null);
      return;
    }
    let active = true;
    void bridge.status().then(
      (value) => {
        if (active) setState(value);
      },
      () => {
        if (active) setState(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const save = (code: string | null) => {
    const bridge = window.desktopPromo;
    if (!bridge || busy) return;
    setBusy(true);
    setFailure(null);
    void bridge.set({ code }).then(
      (outcome) => {
        setBusy(false);
        if (!outcome) {
          setFailure(PROMO_REASON.UNAVAILABLE);
          return;
        }
        if (!outcome.ok) {
          setFailure(outcome.reason);
          return;
        }
        setState(outcome.state);
        setDraft('');
      },
      () => {
        setBusy(false);
        setFailure(PROMO_REASON.UNAVAILABLE);
      },
    );
  };
  const label = state ? promoDiscount(state) : null;
  const tone = state?.expired
    ? TONE.WARNING
    : state?.saved && state.discountBps < PROMO_CODE.maxDiscountBps
      ? TONE.INFO
      : TONE.NEUTRAL;
  const expiry = state ? promoExpiry(state) : null;
  return (
    <Section title="Promo code">
      <div className="preview-settings-rows">
        <div>
          <span>
            Promo code
            <small className="ui-help-text">
              A seller-issued code makes quotes free or discounted. Saved in
              config.toml and sent only to sellers run by the owner that signed
              it.
            </small>
          </span>
          {label ? <Tag tone={tone}>{label}</Tag> : undefined}
        </div>
      </div>
      {expiry ? (
        <p className="ui-help-text">
          {state?.expired ? 'Expired on ' : 'Expires on '}
          {expiry}. Saved codes reach the buyer the next time it starts.
        </p>
      ) : undefined}
      {failure ? (
        <Notice tone={TONE.DANGER}>{promoFailure(failure)}</Notice>
      ) : undefined}
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          const value = draft.trim();
          if (value) save(value);
        }}
      >
        <FormField htmlFor="promo-code" label="Code">
          <FormInput
            id="promo-code"
            value={draft}
            placeholder="gyblos-promo-v1.…"
            autoComplete="off"
            spellCheck={false}
            disabled={busy || !window.desktopPromo}
            onChange={(event) => setDraft(event.target.value)}
          />
        </FormField>
        <FormActions align="start">
          <Button
            type="submit"
            variant={BUTTON_VARIANT.SECONDARY}
            disabled={busy || !draft.trim() || !window.desktopPromo}
          >
            Apply code
          </Button>
          <Button
            type="button"
            variant={BUTTON_VARIANT.SECONDARY}
            disabled={busy || !state?.saved || !window.desktopPromo}
            onClick={() => save(null)}
          >
            Remove
          </Button>
        </FormActions>
      </form>
    </Section>
  );
}
function PolicySettings({ buyer }: { buyer: X402View }) {
  const developer = useDeveloperMode();
  return (
    <>
      <Section title="Sellers">
        <div className="preview-settings-rows">
          <div>
            <span>
              Seller selection
              <small className="ui-help-text">
                Choose a signed offer or use Auto when selecting a model.
              </small>
            </span>
            <span>Per model</span>
          </div>
        </div>
      </Section>
      <Section title="Funds">
        <div className="preview-settings-rows">
          <div>
            <span>
              Use a free model when out of funds
              <small className="ui-help-text">
                Automatic fallback across Chat and API keys is unavailable.
              </small>
            </span>
            <Button
              className="pk-switch"
              role="switch"
              aria-checked={false}
              aria-label="Use a free model when out of funds"
              disabled
            >
              <span className="pk-switch-thumb" />
            </Button>
          </div>
        </div>
      </Section>
      <WalletKeySection />
      <PaymentChannelSettings buyer={buyer} />
      <PromoCodeSection />
      <Section title="Developer">
        <div className="preview-settings-rows">
          <div>
            <span>
              Developer mode
              <small className="ui-help-text">
                Shows Testnet and Mainnet at the top. Test funds and keys never
                move to Mainnet.
              </small>
            </span>
            <Button
              className="pk-switch"
              role="switch"
              aria-checked={developer}
              aria-label="Developer mode"
              onClick={() => setDeveloperMode(!developer)}
            >
              <span className="pk-switch-thumb" />
            </Button>
          </div>
        </div>
      </Section>
    </>
  );
}

function DesignDialog({ font, close }: { font: string; close(): void }) {
  return (
    <>
      <Modal title="Design system" size="lg" close={close}>
        <div className="ui-section">
          <Section title="Buttons">
            <div className="preview-settings-rows">
              <div>
                <span>Standard action</span>
                <Button>Copy</Button>
              </div>
              <div>
                <span>Primary action</span>
                <Button variant={BUTTON_VARIANT.PRIMARY}>Connect a tool</Button>
              </div>
              <div>
                <span>Destructive action</span>
                <Button variant={BUTTON_VARIANT.DANGER}>Delete</Button>
              </div>
              <div>
                <span>Integrated icon</span>
                <IconButton label="Information example">
                  <Info size={16} />
                </IconButton>
              </div>
              <div>
                <span>Disabled</span>
                <Button disabled>Create key</Button>
              </div>
            </div>
          </Section>
          <Section title="Typography">
            <p className="ui-help-text">
              {font}, 13 px interface, 15 px sections
            </p>
          </Section>
          <Section title="Colors">
            <div className="ui-swatch-list">
              <span className="ui-swatch ui-swatch--background">
                Background
              </span>
              <span className="ui-swatch ui-swatch--panel">Surface</span>
              <span className="ui-swatch ui-swatch--accent">#0A28F0</span>
            </div>
          </Section>
          <Section title="Spacing">
            <p className="ui-help-text">
              4, 8, 12, 16, 24 and 32 px. Controls use a 6 px radius.
            </p>
          </Section>
        </div>
      </Modal>
    </>
  );
}
