'use client';

import { useId, type ReactNode } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal, ModalContent, ModalFooter } from '@/components/ui/Modal';
import { useLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';

export function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
    return (
        <label className="block">
            <span className="block text-[12px] font-medium text-foreground/70 mb-1.5">
                {label}
                {note && <span className="text-muted-foreground font-normal"> · {note}</span>}
            </span>
            {children}
        </label>
    );
}

/** Telegram руу гарах товч. Утсан дээр апп, компьютер дээр шинэ цонх нээнэ. */
export function TelegramLink({ href, children, primary }: { href: string; children: ReactNode; primary?: boolean }) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
                'inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium rounded-lg transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                primary
                    ? 'bg-primary text-primary-foreground hover:opacity-90'
                    : 'border border-border text-foreground hover:bg-secondary',
            )}
        >
            {children}
        </a>
    );
}

export function Waiting() {
    const { t } = useLanguage();
    return (
        <span className="inline-flex items-center gap-2 text-[12px] text-muted-foreground" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t.telegram.waiting}
        </span>
    );
}

interface StepProps {
    number: number;
    title: string;
    done: boolean;
    open: boolean;
    onToggle?: () => void;
    /** Дууссан алхмын нэг мөр дүн. */
    summary?: ReactNode;
    note?: string;
    actionLabel?: string;
    children: ReactNode;
}

export function Step({ number, title, done, open, onToggle, summary, note, actionLabel, children }: StepProps) {
    const { t } = useLanguage();
    const id = useId();
    return (
        <li className="px-4 md:px-5 py-4">
            <div className="flex items-center gap-3 min-h-8">
                <span
                    aria-hidden
                    className={cn(
                        'h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-[12px] font-semibold tabular-nums',
                        done ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.06] text-white/60',
                    )}
                >
                    {done ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : number}
                </span>
                <div className="flex-1 min-w-0">
                    <h3 className="text-[14px] font-semibold text-foreground">
                        {title}
                        {note && <span className="ml-2 text-[12px] font-normal text-muted-foreground">{note}</span>}
                    </h3>
                    {summary && <p className="text-[12px] text-muted-foreground mt-0.5 break-words">{summary}</p>}
                </div>
                {onToggle && (
                    <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={id} onClick={onToggle}>
                        {open ? t.common.close : actionLabel}
                    </Button>
                )}
            </div>
            {open && (
                <div id={id} className="mt-3 pl-9 flex flex-col gap-4 text-[13px] text-foreground/80">
                    {children}
                </div>
            )}
        </li>
    );
}

interface ConfirmProps {
    open: boolean;
    title: string;
    body: string;
    action: string;
    loading: boolean;
    onConfirm: () => void;
    onClose: () => void;
}

export function ConfirmModal({ open, title, body, action, loading, onConfirm, onClose }: ConfirmProps) {
    const { t } = useLanguage();
    return (
        <Modal open={open} onOpenChange={(next) => !next && onClose()}>
            <ModalContent size="sm" title={title} description={body} className="dark text-foreground">
                <ModalFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t.common.cancel}
                    </Button>
                    <Button variant="destructive" loading={loading} onClick={onConfirm}>
                        {action}
                    </Button>
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
}
