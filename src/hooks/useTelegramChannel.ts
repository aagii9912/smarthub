import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useLanguage } from '@/contexts/LanguageContext';
import type { TelegramDashboardState } from '@/lib/telegram/setup';
import type { TelegramMemberActionInput, UpdateTelegramSettingsInput } from '@/lib/validations/telegram';

export type TelegramState = TelegramDashboardState;
export type PayoutForm = NonNullable<TelegramState['payout']['form']>;

const PATH = '/api/dashboard/telegram';
const activeShopId = () => (typeof window !== 'undefined' ? localStorage.getItem('smarthub_active_shop_id') : null);
const queryKey = () => ['telegram-channel', activeShopId()];

async function request<T>(path: string, fallbackError: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await fetch(path, {
        method,
        headers: { 'x-shop-id': activeShopId() || '', 'Content-Type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || fallbackError);
    return data as T;
}

export function useTelegramChannel() {
    const { t } = useLanguage();
    return useQuery({
        queryKey: queryKey(),
        queryFn: () => request<TelegramState>(PATH, t.telegram.loadError),
        // Эзэн, суваг нь Telegram дээр холбогддог тул тэр хооронд л байнга шалгана.
        refetchInterval: ({ state: { data } }) =>
            data?.can_manage && data.bot && (data.bot.owner_name === null || !data.bot.private_channel) ? 4_000 : false,
        refetchOnWindowFocus: true,
    });
}

/** Сервер бүх өөрчлөлтийн дараа шинэ төлөвөө буцаадаг. */
function useTelegramMutation<TInput, TResult extends TelegramState>(run: (input: TInput, error: string) => Promise<TResult>) {
    const { t } = useLanguage();
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (input: TInput) => run(input, t.telegram.error),
        onSuccess: (state) => qc.setQueryData(queryKey(), state),
        onError: (err: Error) => toast.error(err.message),
    });
}

export const useConnectTelegramBot = () =>
    useTelegramMutation((token: string, error) => request<TelegramState>(PATH, error, 'POST', { token }));

export const useUpdateTelegramSettings = () =>
    useTelegramMutation((input: UpdateTelegramSettingsInput, error) => request<TelegramState>(PATH, error, 'PATCH', input));

export const useDisconnectTelegramBot = () =>
    useTelegramMutation((_: void, error) => request<TelegramState>(PATH, error, 'DELETE'));

export const useTelegramMemberAction = () =>
    useTelegramMutation((input: TelegramMemberActionInput, error) =>
        request<TelegramState & { telegram_ok: boolean }>(`${PATH}/members`, error, 'POST', input),
    );

/** Дансыг дэлгүүрийн үндсэн тохиргоонд хадгална. Тэр маршрут QPay-г өөрөө холбодог. */
export function useSavePayoutAccount() {
    const { t } = useLanguage();
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (form: PayoutForm) => {
            const { qpay_setup } = await request<{ qpay_setup?: { success: boolean; message?: string } }>(
                '/api/shop',
                t.telegram.error,
                'PATCH',
                form,
            );
            if (!qpay_setup?.success) throw new Error(qpay_setup?.message || t.telegram.payoutFailed);
        },
        onSuccess: () => toast.success(t.telegram.connected),
        onError: (err: Error) => toast.error(err.message),
        onSettled: () => qc.invalidateQueries({ queryKey: queryKey() }),
    });
}
