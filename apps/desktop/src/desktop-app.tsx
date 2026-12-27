import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';

import manifest from '../package.json';
import { channelPreparationTrigger } from './channel-preparation';
import { WINDOW_CHROME } from './constants';
import { prefersLightTheme, themeStyle } from './theme';
import { Activity } from './ui/Activity';
import { Applications } from './ui/Applications';
import { AddFundsDialog } from './ui/BuyerFunding';
import { BuyerSidebar } from './ui/BuyerSidebar';
import { Chat, type ChatHandle } from './ui/Chat';
import { ChatController } from './ui/chat-controller';
import { ChatPaymentSelector } from './ui/ChatPaymentSelector';
import {
  BUTTON_VARIANT,
  MAIN_NAV,
  MODELS,
  NAVIGATION_WIDTH,
  SIDEBAR_MOTION_MS,
  UI_DIALOG,
  UI_VIEW,
  WORKSPACE_BREAKPOINT,
} from './ui/constants';
import { ConversationDetails } from './ui/ConversationDetails';
import { authorizeDemo, DEMO_ACCOUNT, DEMO_AUTH } from './ui/demo-account';
import { DesignSystem } from './ui/DesignSystem';
import {
  deriveDesktopModels,
  resolveAutoNoticeAction,
  runAutoModelSelection,
  selectModelDecision,
  shouldPersistVerifiedOnboarding,
  shouldRefreshBuyerForWallet,
} from './ui/desktop-model-selection';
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
  navigate as navigateState,
  navigationSlideDirection,
  resolveWorkspaceShortcut,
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
import type { PickAction, PickNoticeKind } from './ui/pick-notice';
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
import { useX402 } from './ui/useX402';
import { WalletBackup } from './ui/WalletBackup';
import { BackupReminder, WalletOnboarding } from './ui/WalletOnboarding';
import { useDesktopWallet } from './ui/WalletState';
import { WindowTitlebar } from './ui/WindowTitlebar';

const money = (value: number) => '$' + value.toFixed(2);
export function DesktopApp() {
  const [route, setRoute] = useState(createNavigation);
  const view = route.current;
  const navigation = MAIN_NAV;
  const [billingTab, setBillingTab] = useState<Tab>();
  function navigate(next: View, tab?: Tab) {
    if (next === view) return;
    setBillingTab(tab);
    animateChange(
      () => {
        setRoute((current) => navigateState(current, next));
      },
      navigationSlideDirection(view, next),
      SLIDE_SURFACE.WORKSPACE,
    );
  }
  function goBack() {
    animateChange(
      () => setRoute(back),
      SLIDE_DIRECTION.BACKWARD,
      SLIDE_SURFACE.WORKSPACE,
    );
  }
  function goForward() {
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
    if (shouldRefreshBuyerForWallet(wallet.status)) void refreshBuyer();
  }, [refreshBuyer, wallet.status, wallet.address]);
  const announcements = useNetworkCatalog();
  const { networkModels, autoModels, chatModels } = deriveDesktopModels(
    announcements.snapshot,
    announcements.searchResult,
    x402.state.policy,
    Date.now(),
  );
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
    if (!shouldPersistVerifiedOnboarding(onboarding, marker, verifiedWallet))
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
      const shortcut = resolveWorkspaceShortcut(event, {
        editing,
        dialogOpen: Boolean(document.querySelector('dialog[open]')),
        view,
        chatBusy,
        navigation,
      });
      if (!shortcut) return;
      event.preventDefault();
      if ('history' in shortcut) {
        if (shortcut.history === HISTORY_KEY.BACK) goBack();
        else goForward();
      } else if ('toggleSidebar' in shortcut) toggleSidebar();
      else if ('openQuickActions' in shortcut) setQuickActionsOpen(true);
      else if ('newChat' in shortcut) chatRef.current?.newChat();
      else if (shortcut.destination) navigate(shortcut.destination);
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
  useEffect(() => {
    autoAttempt.current++;
  }, [x402.state.policy?.policyId, view]);
  function chooseAuto(name: string) {
    return runAutoModelSelection({
      name,
      policy: x402.state.policy,
      networkModels,
      startAttempt: () => {
        const attempt = ++autoAttempt.current;
        return () => attempt === autoAttempt.current;
      },
      autoListings: announcements.autoListings,
      balance: async (id) => (await observeBuyerFunding(undefined, id)).funding,
      channels: async () => (await window.desktopChannels?.list()) ?? null,
      notify: setToast,
      commit: (result) => {
        if ('notice' in result) {
          setToast('');
          setAutoNotice(result.notice);
          return;
        }
        if ('model' in result) {
          setModel(result.model);
          setConfirmedPolicy(result.policyId);
        }
        setToast(result.toast);
        if ('view' in result && result.view) navigate(result.view);
        if ('dialog' in result && result.dialog) setModal(result.dialog);
      },
    });
  }
  function choose(next: Model) {
    autoAttempt.current++;
    const decision = selectModelDecision(model, next);
    if (decision.clearPreparation) preparation.select(undefined);
    if (decision.paidModel) setPaidModel(decision.paidModel);
    if (decision.selection) {
      setModel(decision.selection.model);
      setToast(decision.selection.toast);
    }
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
    const decision = resolveAutoNoticeAction(action, name);
    if ('retry' in decision) void chooseAuto(decision.retry);
    else if ('sellersOf' in decision) showSellers(decision.sellersOf);
    else {
      navigate(decision.view);
      if (decision.dialog) setModal(decision.dialog);
    }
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
  if (marker === undefined) return null;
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
          {view === UI_VIEW.CONNECT && (
            <UsdcApiKeys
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
