export const ONBOARDING_REWRITES: readonly [string, string][] = [
  [
    "import { WalletBackup } from './ui/WalletBackup';\n",
    "import { WalletBackup } from './ui/WalletBackup';\nimport { previewOnboardingActive, WalletSetup } from './ui/WalletSetup';\n",
  ],
  [
    '  return (\n    <div\n      style={frameStyle}\n',
    '  if (onboarding)\n    return <WalletSetup light={light} style={frameStyle} onDone={() => setOnboarding(false)} />;\n  return (\n    <div\n      style={frameStyle}\n',
  ],
  [
    '  const navigation = MAIN_NAV;\n',
    '  const navigation = MAIN_NAV;\n  const [onboarding, setOnboarding] = useState(previewOnboardingActive);\n',
  ],
];
