import React from 'react'

interface MenuItemProps {
  children: React.ReactNode
  onClick?: () => void
}

export default function MenuItem({ children, onClick }: MenuItemProps) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left px-3 py-2 text-sm text-slate-100 hover:bg-slate-800 transition"
    >
      {children}
    </button>
  )
}
