// Flat appearance and product information use the shared compact design primitives.
import {
  Code,
  Info,
  Palette,
  Storefront,
  Ticket,
  Wallet,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import { PROMO_CODE } from '@gyblos/protocol/constants';

import type { PromoState } from '../promo-model';
import { Appearance } from './Appearance';
import { BUTTON_VARIANT } from './constants';
import { FormActions, FormField, FormInput } from './Form';
import { setInterfaceFont } from './interface-font';
import { ChoiceMenu, Section } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { TONE, type Tone } from './status-tone';
import { Tag } from './Tag';
import { Button, IconButton, PagePanel } from './UI';

export function Settings({
  light,
  onLightChange,
  version,
}: {
  light: boolean;
  onLightChange(light: boolean): void;
  version: string;
}) {
  const [font, setFont] = useState(() =>
    document.documentElement.dataset.font === 'inter'
      ? 'Inter'
      : 'Instrument Sans',
  );
  const [designOpen, setDesignOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  return (
    <PagePanel>
      <Section title="Appearance" icon={<Palette size={16} weight="bold" />}>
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
      <PolicySettings />
      <Section title="About" icon={<Info size={16} weight="bold" />}>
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

function promoDiscount(discountBps: number): { text: string; tone: Tone } {
  if (discountBps >= PROMO_CODE.maxDiscountBps)
    return { text: 'Free', tone: TONE.NEUTRAL };
  if (discountBps <= 0) return { text: 'Active', tone: TONE.NEUTRAL };
  const percent = (discountBps / 100)
    .toFixed(2)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
  return { text: '-' + percent + '%', tone: TONE.INFO };
}
function expiryLabel(expiresAt: number) {
  if (expiresAt <= 0) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}
function PromoCodeSection() {
  const [state, setState] = useState<PromoState | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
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
    setFailed(false);
    void bridge.set({ code }).then(
      (value) => {
        setBusy(false);
        if (!value) setFailed(true);
        else {
          setState(value);
          setDraft('');
        }
      },
      () => {
        setBusy(false);
        setFailed(true);
      },
    );
  };
  const code = state?.code ?? null;
  const discount = promoDiscount(state?.discountBps ?? 0);
  const expiry = state ? expiryLabel(state.expiresAt) : null;
  return (
    <Section title="Promo code" icon={<Ticket size={16} weight="bold" />}>
      <div className="preview-settings-rows">
        <div>
          <span>
            Promo code
            <small className="ui-help-text">
              A seller-issued code makes quotes free or discounted. Saved in
              selection.json and sent only to the seller that issued it.
            </small>
          </span>
          {code ? <Tag tone={discount.tone}>{discount.text}</Tag> : undefined}
        </div>
      </div>
      {code && expiry ? (
        <p className="ui-help-text">Active until {expiry}.</p>
      ) : undefined}
      {failed ? (
        <Notice tone={TONE.DANGER}>Could not save the promo code.</Notice>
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
            disabled={busy || !code || !window.desktopPromo}
            onClick={() => save(null)}
          >
            Remove
          </Button>
        </FormActions>
      </form>
    </Section>
  );
}
function PolicySettings() {
  return (
    <>
      <Section title="Sellers" icon={<Storefront size={16} weight="bold" />}>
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
      <Section title="Funds" icon={<Wallet size={16} weight="bold" />}>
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
      <PromoCodeSection />
      <Section title="Developer" icon={<Code size={16} weight="bold" />}>
        <div className="preview-settings-rows">
          <div>
            <span>
              Show Testnet
              <small className="ui-help-text">
                Testnet pays with Solana devnet test funds. Mainnet uses real
                USDC.
              </small>
            </span>
            <Button
              className="pk-switch"
              role="switch"
              aria-checked={true}
              aria-label="Show Testnet"
              disabled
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
              {font} · 13 px interface · 15 px sections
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
