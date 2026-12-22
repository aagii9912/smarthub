'use client';

import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useLanguage } from '@/contexts/LanguageContext';
import { useTelegramMemberAction, type TelegramState } from '@/hooks/useTelegramChannel';
import { dateTime } from '@/lib/telegram/format';
import { cn } from '@/lib/utils';
import { ConfirmModal, Field } from './parts';

export function Members({ state }: { state: TelegramState }) {
    const { t } = useLanguage();
    const action = useTelegramMemberAction();
    const period = state.bot?.period_days ?? 30;
    const [removing, setRemoving] = useState<number | null>(null);
    const [grant, setGrant] = useState({ id: '', days: String(period) });
    const [now] = useState(() => Date.now());

    const give = (telegram_user_id: number, days: number, onSuccess?: () => void) =>
        action.mutate(
            { action: 'grant', telegram_user_id, days },
            {
                onSuccess: ({ telegram_ok }) => {
                    if (telegram_ok) toast.success(t.telegram.granted);
                    else toast.warning(t.telegram.grantedSilently);
                    onSuccess?.();
                },
            },
        );
    const submit = (e: FormEvent) => {
        e.preventDefault();
        give(Number(grant.id), Number(grant.days), () => setGrant({ id: '', days: String(period) }));
    };

    return (
        <section aria-labelledby="telegram-members" className="card-outlined hover:!bg-white/[0.02] p-4 md:p-5 flex flex-col gap-4">
            <h2 id="telegram-members" className="text-[15px] font-semibold text-foreground">
                {t.telegram.membersTitle}
            </h2>

            {state.members.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">{t.telegram.membersEmpty}</p>
            ) : (
                <ul className="divide-y divide-white/[0.05] max-h-[480px] overflow-y-auto">
                    {state.members.map((member) => {
                        const active = new Date(member.expires_at).getTime() > now;
                        return (
                            <li key={member.telegram_user_id} className="py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                                <div className="flex-1 min-w-[180px]">
                                    <div className="text-[13px] font-medium text-foreground break-words">
                                        {member.first_name || member.telegram_user_id}
                                        {member.username && (
                                            <span className="text-muted-foreground font-normal"> @{member.username}</span>
                                        )}
                                    </div>
                                    <div className={cn('text-[12px] tabular-nums', active ? 'text-muted-foreground' : 'text-amber-300')}>
                                        {active ? t.telegram.until : t.telegram.expired}: {dateTime(member.expires_at)}
                                    </div>
                                </div>
                                {state.can_manage && (
                                    <div className="flex gap-1">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={action.isPending}
                                            onClick={() => give(member.telegram_user_id, period)}
                                        >
                                            {t.telegram.extend} +{period} {t.telegram.days}
                                        </Button>
                                        {active && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                disabled={action.isPending}
                                                onClick={() => setRemoving(member.telegram_user_id)}
                                            >
                                                {t.telegram.remove}
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}

            {state.can_manage && (
                <form onSubmit={submit} className="pt-4 border-t border-white/[0.05] flex flex-col gap-3">
                    <div>
                        <h3 className="text-[13px] font-semibold text-foreground">{t.telegram.grantTitle}</h3>
                        <p className="text-[12px] text-muted-foreground mt-0.5">{t.telegram.grantHint}</p>
                    </div>
                    <div className="grid grid-cols-[1fr_7rem] gap-3">
                        <Field label={t.telegram.telegramId}>
                            <Input
                                required
                                inputMode="numeric"
                                pattern="\d{3,15}"
                                autoComplete="off"
                                value={grant.id}
                                onChange={(e) => setGrant({ ...grant, id: e.target.value.trim() })}
                            />
                        </Field>
                        <Field label={t.telegram.periodDays}>
                            <Input
                                type="number"
                                required
                                min={1}
                                max={366}
                                value={grant.days}
                                onChange={(e) => setGrant({ ...grant, days: e.target.value })}
                            />
                        </Field>
                    </div>
                    <Button type="submit" variant="outline" className="self-start" loading={action.isPending}>
                        {t.telegram.grant}
                    </Button>
                </form>
            )}

            <ConfirmModal
                open={removing !== null}
                title={t.telegram.removeTitle}
                body={t.telegram.removeBody}
                action={t.telegram.remove}
                loading={action.isPending}
                onClose={() => setRemoving(null)}
                onConfirm={() =>
                    action.mutate(
                        { action: 'revoke', telegram_user_id: removing! },
                        {
                            onSuccess: ({ telegram_ok }) => {
                                if (telegram_ok) toast.success(t.telegram.removed);
                                else toast.warning(t.telegram.removedPartly);
                                setRemoving(null);
                            },
                        },
                    )
                }
            />
        </section>
    );
}
