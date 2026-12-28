import Alert02Glyph from '@hugeicons/core-free-icons/Alert02Icon';
import AlertCircleGlyph from '@hugeicons/core-free-icons/AlertCircleIcon';
import AnalyticsUpGlyph from '@hugeicons/core-free-icons/AnalyticsUpIcon';
import Archive02Glyph from '@hugeicons/core-free-icons/Archive02Icon';
import ArrowDown01Glyph from '@hugeicons/core-free-icons/ArrowDown01Icon';
import ArrowDown02Glyph from '@hugeicons/core-free-icons/ArrowDown02Icon';
import ArrowExpand01Glyph from '@hugeicons/core-free-icons/ArrowExpand01Icon';
import ArrowLeft02Glyph from '@hugeicons/core-free-icons/ArrowLeft02Icon';
import ArrowRight01Glyph from '@hugeicons/core-free-icons/ArrowRight01Icon';
import ArrowRight02Glyph from '@hugeicons/core-free-icons/ArrowRight02Icon';
import ArrowUp02Glyph from '@hugeicons/core-free-icons/ArrowUp02Icon';
import ArrowUpRight01Glyph from '@hugeicons/core-free-icons/ArrowUpRight01Icon';
import Brain02Glyph from '@hugeicons/core-free-icons/Brain02Icon';
import Cancel01Glyph from '@hugeicons/core-free-icons/Cancel01Icon';
import Chart01Glyph from '@hugeicons/core-free-icons/Chart01Icon';
import CheckmarkCircle02Glyph from '@hugeicons/core-free-icons/CheckmarkCircle02Icon';
import CheckmarkSquare02Glyph from '@hugeicons/core-free-icons/CheckmarkSquare02Icon';
import CircleArrowUp02Glyph from '@hugeicons/core-free-icons/CircleArrowUp02Icon';
import Clock01Glyph from '@hugeicons/core-free-icons/Clock01Icon';
import Coins01Glyph from '@hugeicons/core-free-icons/Coins01Icon';
import ComputerGlyph from '@hugeicons/core-free-icons/ComputerIcon';
import ComputerTerminal01Glyph from '@hugeicons/core-free-icons/ComputerTerminal01Icon';
import Copy01Glyph from '@hugeicons/core-free-icons/Copy01Icon';
import DashboardSpeed01Glyph from '@hugeicons/core-free-icons/DashboardSpeed01Icon';
import DashboardSquare01Glyph from '@hugeicons/core-free-icons/DashboardSquare01Icon';
import Delete02Glyph from '@hugeicons/core-free-icons/Delete02Icon';
import DollarCircleGlyph from '@hugeicons/core-free-icons/DollarCircleIcon';
import FilterHorizontalGlyph from '@hugeicons/core-free-icons/FilterHorizontalIcon';
import FlashGlyph from '@hugeicons/core-free-icons/FlashIcon';
import GiftGlyph from '@hugeicons/core-free-icons/GiftIcon';
import GithubGlyph from '@hugeicons/core-free-icons/GithubIcon';
import Globe02Glyph from '@hugeicons/core-free-icons/Globe02Icon';
import HelpCircleGlyph from '@hugeicons/core-free-icons/HelpCircleIcon';
import InformationCircleGlyph from '@hugeicons/core-free-icons/InformationCircleIcon';
import Key01Glyph from '@hugeicons/core-free-icons/Key01Icon';
import LayoutTwoColumnGlyph from '@hugeicons/core-free-icons/LayoutTwoColumnIcon';
import Link01Glyph from '@hugeicons/core-free-icons/Link01Icon';
import Message01Glyph from '@hugeicons/core-free-icons/Message01Icon';
import MinusSignGlyph from '@hugeicons/core-free-icons/MinusSignIcon';
import Moon02Glyph from '@hugeicons/core-free-icons/Moon02Icon';
import MoreHorizontalGlyph from '@hugeicons/core-free-icons/MoreHorizontalIcon';
import PencilEdit02Glyph from '@hugeicons/core-free-icons/PencilEdit02Icon';
import PinGlyph from '@hugeicons/core-free-icons/PinIcon';
import Plug01Glyph from '@hugeicons/core-free-icons/Plug01Icon';
import PlusSignGlyph from '@hugeicons/core-free-icons/PlusSignIcon';
import Pulse01Glyph from '@hugeicons/core-free-icons/Pulse01Icon';
import Refresh01Glyph from '@hugeicons/core-free-icons/Refresh01Icon';
import RotateCcwGlyph from '@hugeicons/core-free-icons/RotateCcwIcon';
import Route01Glyph from '@hugeicons/core-free-icons/Route01Icon';
import Search01Glyph from '@hugeicons/core-free-icons/Search01Icon';
import Settings01Glyph from '@hugeicons/core-free-icons/Settings01Icon';
import Shield01Glyph from '@hugeicons/core-free-icons/Shield01Icon';
import ShuffleGlyph from '@hugeicons/core-free-icons/ShuffleIcon';
import SidebarLeftGlyph from '@hugeicons/core-free-icons/SidebarLeftIcon';
import SourceCodeGlyph from '@hugeicons/core-free-icons/SourceCodeIcon';
import SparklesGlyph from '@hugeicons/core-free-icons/SparklesIcon';
import SquareGlyph from '@hugeicons/core-free-icons/SquareIcon';
import SquareLock02Glyph from '@hugeicons/core-free-icons/SquareLock02Icon';
import StarGlyph from '@hugeicons/core-free-icons/StarIcon';
import Sun03Glyph from '@hugeicons/core-free-icons/Sun03Icon';
import Tick02Glyph from '@hugeicons/core-free-icons/Tick02Icon';
import UnavailableGlyph from '@hugeicons/core-free-icons/UnavailableIcon';
import ViewOffSlashGlyph from '@hugeicons/core-free-icons/ViewOffSlashIcon';
import Wallet01Glyph from '@hugeicons/core-free-icons/Wallet01Icon';
import Wrench01Glyph from '@hugeicons/core-free-icons/Wrench01Icon';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { ComponentType, SVGProps } from 'react';

export type IconWeight = 'light' | 'regular' | 'bold' | 'fill';
export type IconProps = Omit<SVGProps<SVGSVGElement>, 'ref'> & {
  size?: number | string;
  weight?: IconWeight;
};
export type Icon = ComponentType<IconProps>;

const STROKE = 1.5;
const STRONG_STROKE = 2;

function icon(glyph: IconSvgElement, solid = false): Icon {
  return function Drawing({ size = 16, weight, strokeWidth: _, ...props }) {
    return (
      <HugeiconsIcon
        {...props}
        icon={glyph}
        size={size}
        strokeWidth={weight === 'bold' ? STRONG_STROKE : STROKE}
        fill={solid && weight === 'fill' ? 'currentColor' : 'none'}
      />
    );
  };
}

export const Archive = icon(Archive02Glyph);
export const ArrowCircleUp = icon(CircleArrowUp02Glyph);
export const ArrowCounterClockwise = icon(RotateCcwGlyph);
export const ArrowDown = icon(ArrowDown02Glyph);
export const ArrowLeft = icon(ArrowLeft02Glyph);
export const ArrowRight = icon(ArrowRight02Glyph);
export const ArrowUp = icon(ArrowUp02Glyph);
export const ArrowUpRight = icon(ArrowUpRight01Glyph);
export const ArrowsClockwise = icon(Refresh01Glyph);
export const ArrowsOut = icon(ArrowExpand01Glyph);
export const Brain = icon(Brain02Glyph);
export const CaretDown = icon(ArrowDown01Glyph);
export const CaretRight = icon(ArrowRight01Glyph);
export const ChartBar = icon(Chart01Glyph);
export const ChartLineUp = icon(AnalyticsUpGlyph);
export const ChatCircle = icon(Message01Glyph);
export const Check = icon(Tick02Glyph);
export const CheckCircle = icon(CheckmarkCircle02Glyph);
export const CheckSquare = icon(CheckmarkSquare02Glyph);
export const Clock = icon(Clock01Glyph);
export const Code = icon(SourceCodeGlyph);
export const Coins = icon(Coins01Glyph);
export const Columns = icon(LayoutTwoColumnGlyph);
export const Computer = icon(ComputerGlyph);
export const Copy = icon(Copy01Glyph);
export const CurrencyCircleDollar = icon(DollarCircleGlyph);
export const DotsThree = icon(MoreHorizontalGlyph);
export const EyeSlash = icon(ViewOffSlashGlyph);
export const FunnelSimple = icon(FilterHorizontalGlyph);
export const Gauge = icon(DashboardSpeed01Glyph);
export const GearSix = icon(Settings01Glyph);
export const Gift = icon(GiftGlyph);
export const GithubLogo = icon(GithubGlyph);
export const Globe = icon(Globe02Glyph);
export const Heartbeat = icon(Pulse01Glyph);
export const Info = icon(InformationCircleGlyph);
export const Key = icon(Key01Glyph);
export const Lightning = icon(FlashGlyph);
export const LinkSimple = icon(Link01Glyph);
export const LockSimple = icon(SquareLock02Glyph);
export const MagnifyingGlass = icon(Search01Glyph);
export const Minus = icon(MinusSignGlyph);
export const Moon = icon(Moon02Glyph);
export const PencilSimple = icon(PencilEdit02Glyph);
export const PlugsConnected = icon(Plug01Glyph);
export const Plus = icon(PlusSignGlyph);
export const Prohibit = icon(UnavailableGlyph);
export const PushPin = icon(PinGlyph, true);
export const Question = icon(HelpCircleGlyph);
export const Route = icon(Route01Glyph);
export const ShieldCheck = icon(Shield01Glyph);
export const Shuffle = icon(ShuffleGlyph);
export const SidebarSimple = icon(SidebarLeftGlyph);
export const Sparkle = icon(SparklesGlyph);
export const Square = icon(SquareGlyph);
export const SquaresFour = icon(DashboardSquare01Glyph);
export const Star = icon(StarGlyph, true);
export const Sun = icon(Sun03Glyph);
export const Terminal = icon(ComputerTerminal01Glyph);
export const Trash = icon(Delete02Glyph);
export const Wallet = icon(Wallet01Glyph);
export const Warning = icon(Alert02Glyph);
export const WarningCircle = icon(AlertCircleGlyph);
export const Wrench = icon(Wrench01Glyph);
export const X = icon(Cancel01Glyph);
