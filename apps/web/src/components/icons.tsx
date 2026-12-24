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
      <rect width="32" height="32" rx="9" fill="#345be5" />
      <path d="M7 9h11l6 6H13l-6 6h11l6-6" fill="none" stroke="white" strokeWidth="2.7" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
