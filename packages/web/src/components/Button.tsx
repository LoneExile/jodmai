import type { ButtonHTMLAttributes } from 'react';

const VARIANTS = {
  primary: 'bg-accent text-on-accent font-semibold hover:opacity-90',
  secondary: 'border border-line bg-bg-raised font-semibold hover:bg-bg-hover',
  link: 'text-accent font-semibold hover:underline',
  quiet: 'text-text hover:bg-bg-hover',
  warn: 'bg-warn text-on-warn font-semibold hover:opacity-90',
};

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS };

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: Props) {
  return (
    <button
      type={type}
      className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-ui disabled:cursor-progress disabled:opacity-60 pointer-coarse:h-11 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}
