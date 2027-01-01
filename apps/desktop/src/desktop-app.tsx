import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';

import { listingFitsBudget } from '@gyblos/core/seller-selection';

import manifest from '../package.json';
import { channelPreparationTrigger } from './channel-preparation';
import { WINDOW_CHROME } from './constants';
import {
  autoFundingAvailable,
  autoFundingNotice,
  knownShortRenewal,
} from './funding/model';
import { prefersLightTheme, themeStyle } from './theme';
import { Activity } from './ui/Activity';
import type { ConnectTarget, ToolChoice } from './ui/AgentTools';
import {
  announcedModels,
  automaticOffersAvailable,
} from './ui/announced-models';
import { ApiKeysScreen, type KeyRequest } from './ui/ApiKeysScreen';
import { Applications } from './ui/Applications';
import { readAutoFunding } from './ui/buyer-funding-reads';
import { AddFundsDialog } from './ui/BuyerFunding';
import { BuyerSidebar } from './ui/BuyerSidebar';
import { WorkspaceStatus } from './ui/BuyerWelcome';
import { Chat, type ChatHandle } from './ui/Chat';
import { ChatController } from './ui/chat-controller';
import { ChatPaymentSelector } from './ui/ChatPaymentSelector';
import {
  BUTTON_VARIANT,
  MAIN_NAV,
  MODELS,
  NAVIGATION_WIDTH,
  ROUTE_ORDER,
  SIDEBAR_MOTION_MS,
  UI_DIALOG,
  UI_VIEW,
  WORKSPACE_BREAKPOINT,
} from './ui/constants';
import { ConversationDetails } from './ui/ConversationDetails';
import { authorizeDemo, DEMO_ACCOUNT, DEMO_AUTH } from './ui/demo-account';
import { DesignSystem } from './ui/DesignSystem';
import { FormField, FormInput } from './ui/Form';
import { Check, CheckCircle, X } from './ui/Icons';
import { InstallLocationPrompt } from './ui/InstallLocationPrompt';
import { Modal } from './ui/Modal';
import { chatModelFamily } from './ui/model-mark';
import { usdPerMtok } from './ui/model-price';
import type { CatalogModel as Model, View } from './ui/model-types';
import { ModelMark } from './ui/ModelMark';
import { Models } from './ui/Models';
import {
  animateChange,
  MotionPresence,
  SLIDE_DIRECTION,
  SLIDE_SURFACE,
} from './ui/Motion';
import {
  back,
  createNavigation,
  forward,
  HISTORY_KEY,
  historyShortcut,
  navigate as navigateState,
} from './ui/navigation-state';
import { useNetworkCatalog } from './ui/NetworkCatalog';
import { useLocalNode } from './ui/NetworkStatus';
import {
  backupPending,
  backupVerified,
  ONBOARDING_MARKER,
  readOnboardingMarker,
  saveOnboardingMarker,
  type OnboardingMarker,
} from './ui/onboarding-state';
import { PageBody } from './ui/PageBody';
import { PaidSellerDialog } from './ui/PaidSellerDialog';
import { Payments } from './ui/Payments';
import type { Tab } from './ui/PaymentTabs';
import {
  autoPickNotice,
  PICK_ACTION,
  type AutoRefusal,
  type PickAction,
  type PickNoticeKind,
} from './ui/pick-notice';
import { PickNotice } from './ui/PickNotice';
import { QuickActions } from './ui/QuickActions';
import { ReportBugButton } from './ui/ReportBug';
import { Settings } from './ui/Settings';
import { StatusBalance } from './ui/StatusBalance';
import { SystemStatus } from './ui/SystemStatus';
import type { ToolId } from './ui/tools';
import { Button, IconButton } from './ui/UI';
import { UpdateNotice, useDesktopUpdate } from './ui/UpdateNotice';
import { UsdcApiKeys } from './ui/UsdcApiKeys';
import { useBalanceWatch } from './ui/useBalanceWatch';
import { observeBuyerFunding } from './ui/useBuyerFunding';
import { useChatArchive } from './ui/useChatArchive';
import { useDesktopVersion } from './ui/useDesktopVersion';
import { useWelcomeCredit } from './ui/useWelcomeCredit';
import { useX402 } from './ui/useX402';
import { WalletBackup } from './ui/WalletBackup';
import { BackupReminder, WalletOnboarding } from './ui/WalletOnboarding';
import { useDesktopWallet } from './ui/WalletState';
import { WaysToUse } from './ui/WaysToUse';
import { WindowTitlebar } from './ui/WindowTitlebar';
import { WALLET_STATUS } from './wallet/model';

const money = (value: number) => '$' + value.toFixed(2);
export function DesktopApp() {
  const [route, setRoute] = useState(createNavigation);
  const view = route.current;
  const navigation = MAIN_NAV;
  const [billingTab, setBillingTab] = useState<Tab>();
  const [keyRequest, setKeyRequest] = useState<KeyRequest>();
  const [connectTarget, setConnectTarget] = useState<ConnectTarget>();
  const credit = useWelcomeCredit(view === UI_VIEW.KEYS);
  function navigate(next: View, tab?: Tab) {
    if (next === view) return;
    setKeyRequest(undefined);
    setBillingTab(tab);
    const currentIndex = ROUTE_ORDER.findIndex((item) => item === view);
    const nextIndex = ROUTE_ORDER.findIndex((item) => item === next);
    animateChange(
      () => {
        setRoute((current) => navigateState(current, next));
      },
      nextIndex > currentIndex
        ? SLIDE_DIRECTION.FORWARD
        : SLIDE_DIRECTION.BACKWARD,
      SLIDE_SURFACE.WORKSPACE,
    );
  }
  function createKey(tool?: ToolChoice) {
    navigate(UI_VIEW.KEYS);
    setKeyRequest({ tool });
  }
  function goBack() {
    setKeyRequest(undefined);
    animateChange(
      () => setRoute(back),
      SLIDE_DIRECTION.BACKWARD,
      SLIDE_SURFACE.WORKSPACE,
    );
  }
  function goForward() {
    setKeyRequest(undefined);
    animateChange(
      () => setRoute(forward),
      SLIDE_DIRECTION.FORWARD,
      SLIDE_SURFACE.WORKSPACE,
    );
  }
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => window.innerWidth < WORKSPACE_BREAKPOINT.SIDEBAR,
  );
  const { update, act: actUpdate } = useDesktopUpdate();
  const version = useDesktopVersion() ?? manifest.version;
  const [updateOpen, setUpdateOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [sidebarMoving, setSidebarMoving] = useState(false);
  function toggleSidebar() {
    setSidebarMoving(true);
    setSidebarCollapsed((value) => !value);
  }
  useEffect(() => {
    if (!sidebarMoving) return;
    const timer = window.setTimeout(
      () => setSidebarMoving(false),
      SIDEBAR_MOTION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [sidebarCollapsed, sidebarMoving]);
  useEffect(() => {
    function resize() {
      if (window.innerWidth < WORKSPACE_BREAKPOINT.SIDEBAR)
        setSidebarCollapsed(true);
      if (window.innerWidth < WORKSPACE_BREAKPOINT.CONTEXT)
        setContextOpen(false);
    }
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const [light, setLight] = useState(prefersLightTheme);
  const x402 = useX402();
  useBalanceWatch(x402.state.policy?.payer);
  const frameStyle: CSSProperties & {
    '--navigation-width': string;
    '--shell-header-height': string;
  } = {
    '--navigation-width': NAVIGATION_WIDTH.DEFAULT + 'px',
    '--shell-header-height': WINDOW_CHROME.HEIGHT + 'px',
    ...themeStyle(light),
  };
  const network = useLocalNode();
  const wallet = useDesktopWallet();
  const refreshBuyer = x402.refresh;
  useEffect(() => {
    if (wallet.status === WALLET_STATUS.READY) void refreshBuyer();
  }, [refreshBuyer, wallet.status, wallet.address]);
  const announcements = useNetworkCatalog();
  const now = Date.now();
  const networkModels = announcedModels(announcements.snapshot, now);
  const found = announcedModels(announcements.searchResult, now);
  const ids = new Set(networkModels.map((item) => item.id));
  networkModels.push(...found.filter((item) => !ids.has(item.id)));
  const autoModels =
    x402.state.policy?.autoRoutes
      ?.map((route) => route.modelId)
      .filter((name) =>
        automaticOffersAvailable(
          name,
          networkModels,
          !!x402.state.policy?.paidAuto && x402.state.policy.maxAtomic !== '0',
        ),
      ) ?? [];
  const chatModels = [MODELS[0], ...networkModels, ...MODELS.slice(1)];
  // Transport readiness and spending permission are independently enforced by each real coordinator.
  const online = true;
  const [model, setModel] = useState(MODELS[0]);
  const [credits, setCredits] = useState(0);
  const [spent, setSpent] = useState(0);
  const [budget, setBudget] = useState<number>(DEMO_ACCOUNT.DEFAULT_BUDGET);
  const [budgetDraft, setBudgetDraft] = useState(
    String(DEMO_ACCOUNT.DEFAULT_BUDGET),
  );
  const [modal, setModal] = useState<
    (typeof UI_DIALOG)[keyof typeof UI_DIALOG] | null
  >(null);
  const [confirmedPolicy, setConfirmedPolicy] = useState<string>();
  const [paidModel, setPaidModel] = useState<Model | null>(null);
  const [autoNotice, setAutoNotice] = useState<{
    kind: PickNoticeKind;
    name: string;
  } | null>(null);
  const [preparedAt, setPreparedAt] = useState(0);
  const preparation = useMemo(
    () =>
      channelPreparationTrigger({
        prepare: (offerId) => {
          void window.desktopFunding
            ?.prepareChannel(offerId)
            .then((accepted) => {
              if (accepted) setPreparedAt(Date.now());
            })
            .catch(() => undefined);
        },
      }),
    [],
  );
  useEffect(() => preparation.dispose, [preparation]);
  const [marker, setMarker] = useState<OnboardingMarker | null | undefined>(
    undefined,
  );
  const [onboarding, setOnboarding] = useState(false);
  useEffect(() => {
    let current = true;
    void readOnboardingMarker().then((stored) => {
      if (!current) return;
      setMarker(stored);
      setOnboarding(stored === null);
    });
    return () => {
      current = false;
    };
  }, []);
  const finishOnboarding = useCallback((next: OnboardingMarker) => {
    void saveOnboardingMarker(next);
    setMarker(next);
    setOnboarding(false);
  }, []);
  const pendingBackup = backupPending(wallet, marker ?? null);
  const verifiedWallet = backupVerified(wallet);
  useEffect(() => {
    if (
      onboarding ||
      marker === undefined ||
      !verifiedWallet ||
      marker === ONBOARDING_MARKER.VERIFIED
    )
      return;
    void saveOnboardingMarker(ONBOARDING_MARKER.VERIFIED);
    setMarker(ONBOARDING_MARKER.VERIFIED);
  }, [onboarding, verifiedWallet, marker]);
  const [toast, setToast] = useState('');
  const chatRef = useRef<ChatHandle>(null);
  const [chatController] = useState(() => new ChatController('first-chat'));
  const conversationStorage = useChatArchive(chatController);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [sellersOf, setSellersOf] = useState<string>();
  const [chatBusy, setChatBusy] = useState(false);
  const [connectedTools] = useState<ToolId[]>([]);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [view]);
  useEffect(() => {
    function command(event: KeyboardEvent) {
      const editing =
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          Boolean(
            event.target.closest('input, textarea, select, [role="textbox"]'),
          ));
      const direction = historyShortcut(
        event,
        editing || Boolean(document.querySelector('dialog[open]')),
      );
      if (direction) {
        event.preventDefault();
        if (direction === HISTORY_KEY.BACK) goBack();
        else goForward();
        return;
      }
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        document.querySelector('dialog[open]')
      )
        return;
      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        toggleSidebar();
      } else if (key === 'k') {
        event.preventDefault();
        setQuickActionsOpen(true);
      } else if (key === 'n' && view === UI_VIEW.CHAT && !chatBusy) {
        event.preventDefault();
        chatRef.current?.newChat();
      } else if (/^[1-9]$/.test(key) && Number(key) <= navigation.length) {
        event.preventDefault();
        const destination = navigation[Number(key) - 1]?.name;
        if (!destination) return;
        navigate(destination);
      }
    }
    window.addEventListener('keydown', command);
    return () => window.removeEventListener('keydown', command);
  }, [view, chatBusy]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), DEMO_ACCOUNT.TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  const autoAttempt = useRef(0);
  const [autoCheck, setAutoCheck] = useState('');
  function nextAttempt() {
    setAutoCheck('');
    return ++autoAttempt.current;
  }
  function checkingAuto(step: string) {
    setToast(step);
    setAutoCheck(step);
  }
  useEffect(() => {
    nextAttempt();
  }, [x402.state.policy?.policyId, view]);
  async function refuseAuto(
    name: string,
    attempt: number,
    refusal: AutoRefusal,
  ) {
    const kind = await autoPickNotice(
      refusal,
      async () => (await window.desktopChannels?.list()) ?? null,
    );
    if (attempt !== autoAttempt.current) return;
    if (kind) {
      setToast('');
      setAutoNotice({ kind, name });
      return;
    }
    const { available, partial } = refusal;
    setToast(autoFundingNotice(available, partial));
    if (partial) return;
    navigate(UI_VIEW.PAYMENTS);
    if (available === false) setModal(UI_DIALOG.ADD_FUNDS);
  }
  async function chooseAuto(name: string) {
    const policy = x402.state.policy;
    if (!policy?.autoRoutes?.some((route) => route.modelId === name)) return;
    const offers = networkModels.filter((item) => item.name === name);
    const listing = offers[0];
    if (!listing) return;
    const attempt = nextAttempt();
    const paid = policy.paidAuto && policy.maxAtomic !== '0';
    const payableOnly = !paid && offers.some((item) => !item.free);
    if (!automaticOffersAvailable(name, offers, !!paid)) {
      setToast(
        payableOnly
          ? 'Only paid offers are listed. Enable paid Auto in Billing.'
          : 'No free offers are listed for this model.',
      );
      if (payableOnly) navigate(UI_VIEW.PAYMENTS);
      return;
    }
    try {
      await checkAuto({ policy, name, listing, offers, paid: !!paid, attempt });
    } finally {
      if (attempt === autoAttempt.current) setAutoCheck('');
    }
  }
  type AutoPick = {
    policy: NonNullable<typeof x402.state.policy>;
    name: string;
    listing: Model;
    offers: typeof networkModels;
    paid: boolean;
    attempt: number;
  };
  async function checkAuto({ policy, name, listing, paid, ...pick }: AutoPick) {
    const { attempt } = pick;
    let { offers } = pick;
    let partial = false;
    if (paid && !offers.some((item) => item.free)) {
      checkingAuto('Checking seller listings…');
      const current = await announcements.autoListings(name, offers);
      if (attempt !== autoAttempt.current) return;
      offers = current.offers;
      partial = current.partial;
    }
    if (!offers.some((item) => item.free)) {
      const eligible = offers.filter(
        (item) =>
          policy.autoPrices &&
          listingFitsBudget(item.prices, policy.autoPrices, policy.maxAtomic),
      );
      if (!eligible.length) {
        setToast(
          partial
            ? 'The catalog is partial. No verified seller in these results fits your Auto rates. Try again.'
            : 'No listed seller fits your Auto rates and response limit. Review Billing.',
        );
        return;
      }
      checkingAuto('Checking channel funds…');
      const funding = await readAutoFunding(
        eligible,
        async (id) => (await observeBuyerFunding(undefined, id)).funding,
        () => attempt === autoAttempt.current,
      );
      if (attempt !== autoAttempt.current) return;
      const available = autoFundingAvailable(policy, funding);
      if (
        available !== true &&
        (available !== false || partial || knownShortRenewal(funding))
      ) {
        const refusal: AutoRefusal = {
          policy,
          observations: funding,
          available,
          partial,
        };
        await refuseAuto(name, attempt, refusal);
        return;
      }
    }
    setModel({
      id: 'auto/' + name,
      automatic: true,
      name,
      family: 'Auto',
      context: listing.context,
      category: listing.category,
      providers: listing.providers,
      input: 0,
      output: 0,
      free: !paid,
    });
    setConfirmedPolicy(policy.policyId);
    setToast(name + ', Auto selected');
  }
  function choose(next: Model) {
    nextAttempt();
    if (next.free) preparation.select(undefined);
    if (next.id === model.id && (!next.offerId || next.free)) return;
    if (!next.free) {
      setPaidModel(next);
      return;
    }
    setModel(next);
    setToast(next.name + ' selected');
  }
  function showSellers(name: string) {
    navigate(UI_VIEW.MODELS);
    setSellersOf(name);
  }
  function openAddFunds() {
    navigate(UI_VIEW.PAYMENTS);
    setModal(UI_DIALOG.ADD_FUNDS);
  }
  function runAutoNotice(action: PickAction, name: string) {
    setAutoNotice(null);
    if (action === PICK_ACTION.RETRY) void chooseAuto(name);
    else if (action === PICK_ACTION.FUNDS) openAddFunds();
    else if (action === PICK_ACTION.BILLING) navigate(UI_VIEW.PAYMENTS);
    else showSellers(name);
  }
  function authorizeChatRequest() {
    const result = authorizeDemo(
      { credits, spent, budget },
      model.free,
      online,
    );
    if (result.status !== DEMO_AUTH.APPROVED) return result.status;
    setSpent(result.spent);
    setCredits(result.credits);
    return result.status;
  }
  function paymentSelector() {
    return <ChatPaymentSelector onManage={() => navigate(UI_VIEW.PAYMENTS)} />;
  }
  if (marker === undefined) return <WorkspaceStatus />;
  if (onboarding)
    return (
      <WalletOnboarding
        light={light}
        style={frameStyle}
        onFinish={finishOnboarding}
        onCancel={marker ? () => setOnboarding(false) : undefined}
      />
    );
  return (
    <div
      style={frameStyle}
      className={
        'app desktop-frame ' +
        (light ? 'light ' : '') +
        (sidebarCollapsed ? 'sidebar-collapsed ' : '') +
        (sidebarMoving ? 'sidebar-moving' : '')
      }
    >
      <WindowTitlebar
        notify={setToast}
        route={route}
        onNewChat={() => chatRef.current?.newChat()}
        chat={chatController}
        collapsed={sidebarCollapsed}
        contextOpen={contextOpen}
        onSidebar={toggleSidebar}
        onBack={goBack}
        onForward={goForward}
        onContext={() => setContextOpen((open) => !open)}
      />
      <BuyerSidebar
        view={view}
        collapsed={sidebarCollapsed}
        chat={chatController}
        storageState={conversationStorage}
        navigate={(next) => {
          navigate(next);
        }}
        onNewChat={() => {
          chatRef.current?.newChat();
          navigate(UI_VIEW.CHAT);
        }}
        onOpenChat={(id) => {
          chatRef.current?.openChat(id);
          navigate(UI_VIEW.CHAT);
        }}
        onQuickActions={() => setQuickActionsOpen(true)}
        onCreateKey={() => createKey()}
        credit={credit}
        notify={setToast}
      />
      <MotionPresence>
        {quickActionsOpen && (
          <QuickActions
            chat={chatController}
            models={networkModels}
            close={() => setQuickActionsOpen(false)}
            navigate={navigate}
            onOpenChat={(id) => {
              chatRef.current?.openChat(id);
              navigate(UI_VIEW.CHAT);
            }}
            onModel={(offer) => {
              navigate(UI_VIEW.CHAT);
              choose(offer);
            }}
            onSellers={showSellers}
          />
        )}
      </MotionPresence>
      <div id="app-workspace" className="app-body">
        <PageBody
          ref={content}
          chat={view === UI_VIEW.CHAT}
          split={view === UI_VIEW.CONNECT}
        >
          {view === UI_VIEW.CHAT && contextOpen && (
            <ConversationDetails
              chat={chatController}
              records={
                x402.state.summary.available
                  ? x402.state.summary.records
                  : undefined
              }
              close={() => {
                setContextOpen(false);
                requestAnimationFrame(() =>
                  document.getElementById('chat-details-toggle')?.focus(),
                );
              }}
            />
          )}
          <div className="chat-root" hidden={view !== UI_VIEW.CHAT}>
            <Chat
              ref={chatRef}
              chat={chatController}
              storageState={conversationStorage}
              active={view === UI_VIEW.CHAT}
              preparedAt={preparedAt}
              showToolbar={false}
              paymentControl={paymentSelector()}
              x402={x402}
              onReviewX402={() => navigate(UI_VIEW.PAYMENTS)}
              onCheckChannels={() => navigate(UI_VIEW.PAYMENTS, 'channels')}
              onBusyChange={setChatBusy}
              model={model}
              online={online}
              onAuthorize={authorizeChatRequest}
              connectedTools={connectedTools}
              onConnections={() => navigate(UI_VIEW.CONNECT)}
              onSettings={() => navigate(UI_VIEW.SETTINGS)}
              onBrowseApplications={() => navigate(UI_VIEW.TOOLS)}
              models={chatModels}
              confirmedPolicy={confirmedPolicy}
              onDefaultModel={() => setModel(MODELS[0])}
              autoModels={autoModels}
              onAutoModel={(name) => void chooseAuto(name)}
              checking={autoCheck}
              onSelectModel={(id) => {
                const next = chatModels.find((item) => item.id === id);
                if (next) choose(next);
              }}
              onBrowseModels={() => navigate(UI_VIEW.MODELS)}
            />
          </div>
          {view === UI_VIEW.MODELS && (
            <Models
              selected={model.id}
              sellersOf={sellersOf}
              onSellers={setSellersOf}
              onSelect={choose}
              catalog={announcements}
              networkModels={networkModels}
              auto={
                x402.state.policy && {
                  policy: x402.state.policy,
                  buyerModels: autoModels,
                  paid: !!x402.state.policy.paidAuto,
                  selected: !!model.automatic,
                  choose: (name) => void chooseAuto(name),
                }
              }
            />
          )}
          {view === UI_VIEW.KEYS && (
            <ApiKeysScreen
              request={keyRequest}
              onRequestDone={() => setKeyRequest(undefined)}
              credit={credit}
              onPayments={() => navigate(UI_VIEW.PAYMENTS)}
              onCreated={(id, tool) => setConnectTarget({ id, tool })}
              onConnect={(id, tool) => {
                setConnectTarget({ id, tool });
                navigate(UI_VIEW.CONNECT);
              }}
            />
          )}
          {view === UI_VIEW.WAYS && <WaysToUse />}
          {view === UI_VIEW.CONNECT && (
            <UsdcApiKeys
              target={connectTarget}
              onCreateKey={createKey}
              contextOpen={contextOpen}
              onCloseContext={() => setContextOpen(false)}
              onPayments={() => navigate(UI_VIEW.PAYMENTS)}
            />
          )}
          {view === UI_VIEW.TOOLS && <Applications />}
          {view === UI_VIEW.PAYMENTS && pendingBackup && (
            <BackupReminder onBackup={() => setOnboarding(true)} />
          )}
          {view === UI_VIEW.ACTIVITY && (
            <Activity
              x402={x402}
              chat={chatController}
              onOpenChat={(id) => {
                chatRef.current?.openChat(id);
                navigate(UI_VIEW.CHAT);
              }}
            />
          )}
          {view === UI_VIEW.PAYMENTS && (
            <Payments
              initialTab={billingTab}
              chat={chatController}
              onOpenChat={(id) => {
                chatRef.current?.openChat(id);
                navigate(UI_VIEW.CHAT);
              }}
              x402={x402}
              onChat={() => navigate(UI_VIEW.CHAT)}
              onSettings={() => navigate(UI_VIEW.SETTINGS)}
              onConnections={() => navigate(UI_VIEW.CONNECT)}
              onBackup={() => setModal(UI_DIALOG.BACKUP)}
              onAddFunds={() => setModal(UI_DIALOG.ADD_FUNDS)}
              notify={setToast}
            />
          )}
          {view === UI_VIEW.SETTINGS && (
            <Settings
              light={light}
              onLightChange={setLight}
              version={version}
              buyer={x402}
            />
          )}
        </PageBody>
      </div>
      <footer className="preview-status-bar" aria-label="App status">
        <SystemStatus
          update={update}
          onUpdate={() => setUpdateOpen(true)}
          state={network.state}
          onRetry={network.retry}
          onPayments={() => navigate(UI_VIEW.PAYMENTS)}
        />
        <span className="preview-status-end">
          <StatusBalance
            payer={x402.state.policy?.payer}
            buyerBusy={x402.busy}
            refreshStatus={x402.refresh}
            onPayments={() => navigate(UI_VIEW.PAYMENTS)}
            notify={setToast}
          />
          <UpdateNotice
            update={update}
            act={actUpdate}
            open={updateOpen}
            setOpen={setUpdateOpen}
          />
          <ReportBugButton />
          <span className="preview-version">Gyblos {version}</span>
        </span>
      </footer>
      <MotionPresence>
        {modal === UI_DIALOG.DESIGN_SYSTEM && (
          <Modal
            title="Design system"
            description="Shared visual components for the buyer app."
            close={() => setModal(null)}
          >
            <DesignSystem />
          </Modal>
        )}
      </MotionPresence>
      <MotionPresence>
        {modal === UI_DIALOG.ADD_FUNDS && (
          <AddFundsDialog
            payer={x402.state.policy?.payer}
            close={() => setModal(null)}
          />
        )}
      </MotionPresence>
      <MotionPresence>
        {modal === UI_DIALOG.BACKUP && (
          <Modal title="Wallet backup" close={() => setModal(null)}>
            <WalletBackup />
          </Modal>
        )}
      </MotionPresence>
      <MotionPresence>
        {modal === UI_DIALOG.BUDGET && (
          <Modal
            title="Daily spending limit"
            description="Applies to the USDC chat preview only."
            close={() => setModal(null)}
          >
            <FormField htmlFor={UI_DIALOG.BUDGET} label="Daily limit ($)">
              <FormInput
                id={UI_DIALOG.BUDGET}
                type="number"
                min="0"
                value={budgetDraft}
                onChange={(event) => setBudgetDraft(event.target.value)}
              />
            </FormField>
            <p className="modal-note">Free models do not use this limit.</p>
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              className="wide"
              onClick={() => {
                const value = Number(budgetDraft);
                if (!Number.isFinite(value) || value < 0) {
                  setToast('Enter a valid nonnegative limit.');
                  return;
                }
                setBudget(value);
                setModal(null);
              }}
            >
              Save limit
              <Check size={16} />
            </Button>
          </Modal>
        )}
      </MotionPresence>
      <MotionPresence>
        {paidModel?.offerId ? (
          <PaidSellerDialog
            key={paidModel.id}
            model={paidModel}
            buyer={x402}
            addFunds={() => {
              setPaidModel(null);
              openAddFunds();
            }}
            chooseAnother={() => {
              setPaidModel(null);
              showSellers(paidModel.name);
            }}
            review={() => {
              setPaidModel(null);
              navigate(UI_VIEW.PAYMENTS);
            }}
            close={() => setPaidModel(null)}
            confirm={(policyId, waits) => {
              setConfirmedPolicy(policyId);
              preparation.select(waits ? undefined : paidModel.offerId);
              setModel(paidModel);
              setPaidModel(null);
              setToast('Model selected');
            }}
          />
        ) : (
          paidModel && (
            <Modal title="Use a paid model?" close={() => setPaidModel(null)}>
              <div className="paid-model-summary">
                <ModelMark
                  family={chatModelFamily(paidModel)}
                  name={paidModel.name}
                />
                <strong>{paidModel.name}</strong>
              </div>
              <div className="paid-terms">
                <div>
                  <span>Input / 1M tokens</span>
                  <strong>{usdPerMtok(paidModel.input)}</strong>
                </div>
                <div>
                  <span>Output / 1M tokens</span>
                  <strong>{usdPerMtok(paidModel.output)}</strong>
                </div>
                <div>
                  <span>Your device daily limit</span>
                  <strong>{money(budget)}</strong>
                </div>
              </div>
              <p className="modal-note">
                Your model stays selected. Gyblos won’t silently switch from a
                free to a paid offer.
              </p>
              <Button
                variant={BUTTON_VARIANT.PRIMARY}
                className="wide"
                onClick={() => {
                  setModel(paidModel);
                  setPaidModel(null);
                  setToast('Model selected');
                }}
              >
                Use this model <Check size={16} />
              </Button>
            </Modal>
          )
        )}
      </MotionPresence>
      <MotionPresence>
        {autoNotice && (
          <PickNotice
            kind={autoNotice.kind}
            close={() => setAutoNotice(null)}
            run={(action) => runAutoNotice(action, autoNotice.name)}
          />
        )}
      </MotionPresence>
      <MotionPresence>
        {toast && (
          <div className="toast" role="status">
            <CheckCircle size={18} />
            {toast}
            <IconButton
              label="Dismiss notification"
              onClick={() => setToast('')}
            >
              <X size={15} />
            </IconButton>
          </div>
        )}
      </MotionPresence>
      <InstallLocationPrompt />
    </div>
  );
}
