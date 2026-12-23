import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Icon } from './icons.js'
import type { IconName } from './icons.js'

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'text' | 'ghost'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  icon?: IconName
  loading?: boolean
  children?: ReactNode
}

export function Button({
  variant = 'default',
  size = 'md',
  icon,
  loading = false,
  children,
  className,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const cls = ['btn', variant !== 'default' ? variant : '', size === 'sm' ? 'sm' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  return (
    <button type={type} className={cls} disabled={disabled || loading} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      {children != null ? <span>{children}</span> : null}
    </button>
  )
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconName
  /** 必填：图标按钮必须有可读名称。 */
  label: string
  size?: 'md' | 'sm'
}

export function IconButton({ icon, label, size = 'md', className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      className={`icon-btn ${size === 'sm' ? 'sm' : ''} ${className ?? ''}`.trim()}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  )
}
