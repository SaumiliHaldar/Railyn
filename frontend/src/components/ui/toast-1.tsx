'use client';

import React, { createContext, useContext, useCallback } from 'react';
import { Toast, Toaster, createToaster } from '@ark-ui/react/toast';
import { Portal } from '@ark-ui/react/portal';
import { X } from 'lucide-react';
import { NoticeAlert, type NoticeAlertTone } from './notice-alert';

type ToastType = 'success' | 'error' | 'warning' | 'info';
type ToastPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

interface ToastContextType {
  showToast: (message: string, type?: ToastType, _position?: ToastPosition) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

// Ark UI's createToaster manages placement, overlap, and gap.
const toaster = createToaster({
  placement: 'bottom-end',
  gap: 16,
  overlap: true,
});

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const showToast = useCallback((message: string, type: ToastType = 'info', _position?: ToastPosition) => {
    const defaultTitles = {
      success: 'Success!',
      error: 'Error occurred',
      warning: 'Warning',
      info: 'Information',
    };

    toaster.create({
      title: defaultTitles[type],
      description: message,
      type: type,
    });
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <Portal>
        <Toaster toaster={toaster}>
          {(toast) => <ToastItem toast={toast} />}
        </Toaster>
      </Portal>
    </ToastContext.Provider>
  );
};

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
};

// Toast card = Ark's animated shell + NoticeAlert. White base keeps the tinted alert opaque over the page.
const toneFor: Record<ToastType, NoticeAlertTone> = {
  success: 'success',
  error: 'destructive',
  warning: 'warning',
  info: 'info',
};

const ToastItem = ({ toast }: { toast: any }) => (
  <Toast.Root
    className="relative min-w-[min(20rem,calc(100vw_-_2rem))] max-w-[min(24rem,calc(100vw_-_2rem))] rounded-md bg-white shadow-[0_12px_32px_rgba(15,23,42,0.12)] transition-all duration-300 ease-default will-change-transform h-(--height) opacity-(--opacity) translate-x-(--x) translate-y-(--y) scale-(--scale) z-(--z-index)"
  >
    {/* role=undefined: Ark's toast root already announces it; avoid a second "alert". */}
    <NoticeAlert role={undefined} tone={toneFor[toast.type as ToastType] ?? 'info'} title={toast.title} description={toast.description} className="pr-9!" />
    <Toast.CloseTrigger className="absolute top-2 right-2 p-1 rounded-md text-slate-500 opacity-70 transition hover:opacity-100 hover:bg-black/5">
      <X className="w-3.5 h-3.5" />
    </Toast.CloseTrigger>
  </Toast.Root>
);
