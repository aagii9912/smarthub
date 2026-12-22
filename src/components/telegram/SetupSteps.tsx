'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Send } from 'lucide-react';
import { toast } from 'sonner';
import { BANK_OPTIONS } from '@/components/setup/PayoutSetupStep';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useLanguage } from '@/contexts/LanguageContext';
import {
    useConnectTelegramBot,
    useDisconnectTelegramBot,
    useSavePayoutAccount,
    useUpdateTelegramSettings,
    type PayoutForm as PayoutValues,
    type TelegramState,
} from '@/hooks/useTelegramChannel';
import { money } from '@/lib/telegram/format';
import { ConfirmModal, Field, Step, TelegramLink, Waiting } from './parts';

type Bot = NonNullable<TelegramState['bot']>;
type StepKey = 'payout' | 'bot' | 'owner' | 'private' | 'offer' | 'public';

const selectCls =
    'flex h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/20';

function PayoutForm({ initial }: { initial: PayoutValues }) {
    const { t } = useLanguage();
    const save = useSavePayoutAccount();
    const [form, setForm] = useState(initial);
    const text = (key: 'account_name' | 'account_number' | 'register_number' | 'phone') => ({
        value: form[key],
        required: true,
        onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
    });
    const submit = (e: FormEvent) => {
        e.preventDefault();
        save.mutate({
            ...form,
            account_name: form.account_name.trim(),
            account_number: form.account_number.replace(/\s/g, ''),
            register_number: form.register_number.trim(),
            phone: form.phone.trim(),
        });
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-4">
            <p>{t.telegram.payoutHint}</p>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t.telegram.bank}>
                    <select
                        className={selectCls}
                        required
                        value={form.bank_name}
                        onChange={(e) => setForm({ ...form, bank_name: e.target.value })}
                    >
                        <option value="">{t.telegram.chooseBank}</option>
                        {BANK_OPTIONS.map((bank) => (
                            <option key={bank.value} value={bank.value}>
                                {bank.label}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label={t.telegram.accountNumber}>
                    <Input inputMode="numeric" autoComplete="off" {...text('account_number')} />
                </Field>
                <Field label={t.telegram.accountName}>
                    <Input {...text('account_name')} />
                </Field>
                <Field label={t.telegram.ownerType}>
                    <select
                        className={selectCls}
                        value={form.merchant_type}
                        onChange={(e) => setForm({ ...form, merchant_type: e.target.value as PayoutValues['merchant_type'] })}
                    >
                        <option value="person">{t.telegram.person}</option>
                        <option value="company">{t.telegram.company}</option>
                    </select>
                </Field>
                <Field label={t.telegram.registerNumber}>
                    <Input autoComplete="off" {...text('register_number')} />
                </Field>
                <Field label={t.telegram.phone}>
                    <Input type="tel" {...text('phone')} />
                </Field>
            </div>
            <Button type="submit" className="self-start" loading={save.isPending}>
                {t.telegram.connect}
            </Button>
        </form>
    );
}

function BotForm({ onDone }: { onDone: () => void }) {
    const { t } = useLanguage();
    const connect = useConnectTelegramBot();
    const [token, setToken] = useState('');
    const submit = (e: FormEvent) => {
        e.preventDefault();
        connect.mutate(token.trim(), {
            onSuccess: () => {
                setToken('');
                toast.success(t.telegram.connected);
                onDone();
            },
        });
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-4">
            <ol className="list-decimal pl-4 flex flex-col gap-1">
                <li>{t.telegram.botStep1}</li>
                <li>{t.telegram.botStep2}</li>
                <li>{t.telegram.botStep3}</li>
            </ol>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                    <Field label={t.telegram.token}>
                        <Input
                            required
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="123456789:AA..."
                            value={token}
                            onChange={(e) => setToken(e.target.value)}
                        />
                    </Field>
                </div>
                <Button type="submit" loading={connect.isPending}>
                    {t.telegram.connect}
                </Button>
            </div>
        </form>
    );
}

function OfferForm({ bot, onDone }: { bot: Bot; onDone: () => void }) {
    const { t } = useLanguage();
    const update = useUpdateTelegramSettings();
    const [form, setForm] = useState({
        course_name: bot.course_name ?? '',
        price: bot.price ? String(bot.price) : '',
        period_days: String(bot.period_days),
        support_username: bot.support_username ?? '',
    });
    const text = (key: keyof typeof form) => ({
        value: form[key],
        onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
    });
    const submit = (e: FormEvent) => {
        e.preventDefault();
        update.mutate(
            { ...form, price: Number(form.price), period_days: Number(form.period_days) },
            {
                onSuccess: () => {
                    toast.success(t.telegram.saved);
                    onDone();
                },
            },
        );
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t.telegram.courseName}>
                    <Input required maxLength={80} {...text('course_name')} />
                </Field>
                <Field label={t.telegram.price}>
                    <Input type="number" required min={100} max={10_000_000} step={1} inputMode="numeric" {...text('price')} />
                </Field>
                <Field label={t.telegram.periodDays}>
                    <Input type="number" required min={1} max={366} step={1} inputMode="numeric" {...text('period_days')} />
                </Field>
                <Field label={t.telegram.support} note={t.telegram.optional}>
                    <Input placeholder="@username" autoComplete="off" {...text('support_username')} />
                </Field>
            </div>
            <Button type="submit" className="self-start" loading={update.isPending}>
                {t.telegram.save}
            </Button>
        </form>
    );
}

export function SetupSteps({ state }: { state: TelegramState }) {
    const { t } = useLanguage();
    const { bot, payout } = state;
    const update = useUpdateTelegramSettings();
    const disconnect = useDisconnectTelegramBot();
    const [editing, setEditing] = useState<StepKey | null>(null);
    const [confirming, setConfirming] = useState<'bot' | 'private' | null>(null);

    const done: Record<StepKey, boolean> = {
        payout: payout.active,
        bot: !!bot,
        owner: !!bot && bot.owner_name !== null,
        private: !!bot?.private_channel,
        offer: !!bot?.course_name && !!bot.price,
        public: !!bot?.public_channel,
    };
    // Дараагийн заавал хийх алхам өөрөө нээлттэй байна. Бусдыг товчоор нь нээнэ.
    const order: StepKey[] = ['payout', 'bot', 'owner', 'private', 'offer', 'public'];
    const next = order.find((key) => !done[key] && key !== 'public');
    const open = editing ?? next;
    const step = (key: StepKey, actionLabel = t.telegram.edit) => ({
        number: order.indexOf(key) + 1,
        done: done[key],
        open: open === key,
        actionLabel,
        onToggle: open === key && editing === null ? undefined : () => setEditing(editing === key ? null : key),
    });
    const close = () => setEditing(null);

    return (
        <section aria-labelledby="telegram-setup" className="card-outlined hover:!bg-white/[0.02]">
            <h2 id="telegram-setup" className="px-4 md:px-5 pt-4 md:pt-5 text-[15px] font-semibold text-foreground">
                {t.telegram.setupTitle}
            </h2>
            <ol className="divide-y divide-white/[0.05]">
                <Step
                    {...step('payout', done.payout ? t.telegram.change : t.telegram.connect)}
                    title={t.telegram.payoutTitle}
                    summary={done.payout && `${t.telegram.payoutDone} ${payout.account_last4}`}
                >
                    {done.payout ? (
                        <p>
                            {t.telegram.payoutChange}{' '}
                            <Link href="/dashboard/settings" className="text-primary underline underline-offset-2">
                                {t.telegram.openSettings}
                            </Link>
                        </p>
                    ) : (
                        payout.form && <PayoutForm initial={payout.form as PayoutValues} />
                    )}
                </Step>

                <Step
                    {...step('bot', done.bot ? t.telegram.change : t.telegram.connect)}
                    title={t.telegram.botTitle}
                    summary={bot && `@${bot.username}`}
                >
                    <BotForm onDone={close} />
                    {bot && (
                        <Button
                            variant="link"
                            className="self-start text-destructive"
                            onClick={() => setConfirming('bot')}
                        >
                            {t.telegram.disconnect}
                        </Button>
                    )}
                </Step>

                <Step
                    {...step('owner', done.owner ? t.telegram.change : t.telegram.connect)}
                    title={t.telegram.ownerTitle}
                    summary={done.owner && bot?.owner_name}
                >
                    {!bot ? (
                        <p>{t.telegram.needBot}</p>
                    ) : (
                        <>
                            <p>{t.telegram.ownerHint}</p>
                            {bot.owner_link ? (
                                <div className="flex flex-wrap items-center gap-4">
                                    <TelegramLink href={bot.owner_link} primary>
                                        <Send className="h-4 w-4" /> {t.telegram.openTelegram}
                                    </TelegramLink>
                                    <Waiting />
                                </div>
                            ) : (
                                <Button
                                    variant="outline"
                                    className="self-start"
                                    loading={update.isPending}
                                    onClick={() => update.mutate({ reset_owner: true }, { onSuccess: close })}
                                >
                                    {t.telegram.change}
                                </Button>
                            )}
                        </>
                    )}
                </Step>

                <Step
                    {...step('private', done.private ? t.telegram.change : t.telegram.connect)}
                    title={t.telegram.privateTitle}
                    summary={bot?.private_channel?.title}
                >
                    {!bot || !done.owner ? (
                        <p>{bot ? t.telegram.needOwner : t.telegram.needBot}</p>
                    ) : bot.private_channel ? (
                        <Button variant="outline" className="self-start" onClick={() => setConfirming('private')}>
                            {t.telegram.change}
                        </Button>
                    ) : (
                        <>
                            <p>{t.telegram.privateHint}</p>
                            <div className="flex flex-wrap items-center gap-4">
                                <TelegramLink href={bot.add_private_url} primary>
                                    <Send className="h-4 w-4" /> {t.telegram.addToChannel}
                                </TelegramLink>
                                <Waiting />
                            </div>
                        </>
                    )}
                </Step>

                <Step
                    {...step('offer')}
                    title={t.telegram.offerTitle}
                    summary={
                        done.offer &&
                        bot &&
                        `${bot.course_name}, ${money(bot.price!)} / ${bot.period_days} ${t.telegram.days}`
                    }
                >
                    {bot ? <OfferForm key={bot.username} bot={bot} onDone={close} /> : <p>{t.telegram.needBot}</p>}
                </Step>

                <Step
                    {...step('public', done.public ? t.telegram.change : t.telegram.connect)}
                    title={t.telegram.publicTitle}
                    note={done.public ? undefined : t.telegram.optional}
                    summary={bot?.public_channel && `${bot.public_channel.title} (@${bot.public_channel.username})`}
                >
                    {!bot || !done.owner ? (
                        <p>{bot ? t.telegram.needOwner : t.telegram.needBot}</p>
                    ) : bot.public_channel ? (
                        <Button
                            variant="outline"
                            className="self-start"
                            loading={update.isPending}
                            onClick={() => update.mutate({ reset_channel: 'public' }, { onSuccess: close })}
                        >
                            {t.telegram.change}
                        </Button>
                    ) : (
                        <>
                            <p>{t.telegram.publicHint}</p>
                            <div>
                                <TelegramLink href={bot.add_public_url}>
                                    <Send className="h-4 w-4" /> {t.telegram.addToChannel}
                                </TelegramLink>
                            </div>
                        </>
                    )}
                </Step>
            </ol>

            <ConfirmModal
                open={confirming === 'bot'}
                title={t.telegram.disconnectTitle}
                body={t.telegram.disconnectBody}
                action={t.telegram.disconnect}
                loading={disconnect.isPending}
                onClose={() => setConfirming(null)}
                onConfirm={() =>
                    disconnect.mutate(undefined, {
                        onSuccess: () => {
                            setConfirming(null);
                            close();
                        },
                    })
                }
            />
            <ConfirmModal
                open={confirming === 'private'}
                title={t.telegram.changePrivateTitle}
                body={t.telegram.changePrivateBody}
                action={t.telegram.change}
                loading={update.isPending}
                onClose={() => setConfirming(null)}
                onConfirm={() =>
                    update.mutate(
                        { reset_channel: 'private' },
                        {
                            onSuccess: () => {
                                setConfirming(null);
                                close();
                            },
                        },
                    )
                }
            />
        </section>
    );
}
