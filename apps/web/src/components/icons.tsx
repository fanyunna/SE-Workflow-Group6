import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleX,
  Clock,
  CodeXml,
  Copy,
  Cpu,
  Download,
  Ellipsis,
  ExternalLink,
  FileSearch,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  House,
  Info,
  Layers,
  Lightbulb,
  List,
  Lock,
  Map,
  Maximize,
  MessageSquareText,
  Minus,
  Monitor,
  Moon,
  Package,
  PanelLeft,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  TriangleAlert,
  Users,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { SVGProps } from 'react'

const icons = {
  panel: PanelLeft,
  plus: Plus,
  minus: Minus,
  folder: FolderOpen,
  right: ChevronRight,
  left: ChevronLeft,
  down: ChevronDown,
  up: ChevronUp,
  file: FileText,
  doc: BookOpen,
  users: Users,
  settings: SlidersHorizontal,
  flow: Workflow,
  play: Play,
  pause: Pause,
  stop: Square,
  check: Check,
  circle: CircleCheck,
  close: X,
  chat: MessageSquareText,
  idea: Lightbulb,
  review: FileSearch,
  code: CodeXml,
  box: Package,
  fit: Maximize,
  zoom: Search,
  clock: Clock,
  shield: ShieldCheck,
  terminal: Terminal,
  layers: Layers,
  arrow: ArrowRight,
  model: Cpu,
  more: Ellipsis,
  branch: GitBranch,
  download: Download,
  spark: Sparkles,
  alert: TriangleAlert,
  xcircle: CircleX,
  copy: Copy,
  refresh: RefreshCw,
  info: Info,
  list: List,
  map: Map,
  search: Search,
  edit: Pencil,
  send: Send,
  trash: Trash2,
  external: ExternalLink,
  wrench: Wrench,
  lock: Lock,
  history: History,
  home: House,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
} satisfies Record<string, LucideIcon>

export type IconName = keyof typeof icons

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  /** 提供 title 时图标作为有语义的图片暴露给辅助技术；否则视为装饰。 */
  title?: string
  size?: number
}

export function Icon({ name, title, className, size, ...rest }: IconProps) {
  const Glyph = icons[name]
  return (
    <Glyph
      className={className ?? 'ico'}
      width={size}
      height={size}
      strokeWidth={1.7}
      focusable="false"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      {...rest}
    >
      {title ? <title key="title">{title}</title> : null}
    </Glyph>
  )
}

export function Logo({ size = 31 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="30" height="30" rx="6" fill="var(--logo-bg, #111111)" />
      <path
        d="M10 14 A6 6 0 1 1 16 22 A6 6 0 0 1 22 14"
        stroke="var(--logo-fg, #ffffff)"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 14 L7 17 L10 20"
        stroke="var(--logo-fg, #ffffff)"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
