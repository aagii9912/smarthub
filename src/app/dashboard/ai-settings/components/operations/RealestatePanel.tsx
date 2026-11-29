'use client';

import { labelCls, inputCls } from '../shared-styles';
import { cn } from '@/lib/utils';
import { REALESTATE_COMPANY_TYPES } from '@/lib/industry-packs/builtin/realestate';
import { ChipArrayInput } from './ChipArrayInput';
import { getBoolean, getNumber, getString, getStringArray, type Setup, type SetField } from './utils';

interface RealestatePanelProps {
    data: Setup;
    setField: SetField;
}

function optNum(v: number | undefined): string {
    return typeof v === 'number' ? String(v) : '';
}

/**
 * "Бизнесийн мэдээлэл" — үл хөдлөхийн борлуулалтын компани. Энд бөглөсөн бүхэн
 * AI-ийн prompt-д орно (industry-packs/builtin/realestate → renderSetup), тэгэхээр
 * талбар бүр нь сонирхогчийн байнга асуудаг асуултын хариу байх ёстой.
 */
export function RealestatePanel({ data, setField }: RealestatePanelProps) {
    const companyType = getString(data, 'company_type');
    const barter = getBoolean(data, 'barter_accepted');

    return (
        <div className="space-y-5">
            <div>
                <label className={labelCls}>Компанийн төрөл</label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {REALESTATE_COMPANY_TYPES.map((o) => (
                        <button
                            key={o.value}
                            type="button"
                            onClick={() => setField('company_type', companyType === o.value ? undefined : o.value)}
                            className={cn(
                                'p-3 rounded-xl border text-left transition-all',
                                companyType === o.value
                                    ? 'border-[var(--border-accent)] bg-[color-mix(in_oklab,var(--brand-indigo)_10%,transparent)]'
                                    : 'border-white/[0.08] bg-white/[0.02] hover:border-white/[0.15] hover:bg-white/[0.04]',
                            )}
                        >
                            <p className="text-[12.5px] font-semibold text-foreground tracking-[-0.01em]">
                                {o.label}
                            </p>
                        </button>
                    ))}
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                    <label className={labelCls}>Борлуулалтын менежерийн тоо</label>
                    <input
                        type="number"
                        min={0}
                        className={inputCls}
                        placeholder="5"
                        value={optNum(getNumber(data, 'agent_count'))}
                        onChange={(e) => setField('agent_count', e.target.value ? Number(e.target.value) : undefined)}
                    />
                </div>
                <div>
                    <label className={labelCls}>Үйл ажиллагааны бүс</label>
                    <input
                        type="text"
                        className={inputCls}
                        placeholder="ХУД, БЗД, Яармаг..."
                        value={getString(data, 'service_areas')}
                        onChange={(e) => setField('service_areas', e.target.value || undefined)}
                    />
                </div>
            </div>

            <ChipArrayInput
                label="Борлуулж буй төсөл / хотхон"
                items={getStringArray(data, 'projects')}
                onChange={(next) => setField('projects', next)}
                placeholder="Жишээ: Ривер Гарден, Хүннү 2222..."
                helpText="Зар нэмэхдээ эдгээр нэрийг «Төсөл / хотхон» талбарт ашиглавал тайлан төслөөр задарна."
            />

            <ChipArrayInput
                label="Үйлчилгээ"
                items={getStringArray(data, 'deal_types')}
                onChange={(next) => setField('deal_types', next)}
                placeholder="Зарах, Түрээслэх..."
            />

            <div>
                <label className={labelCls}>Төлбөрийн нөхцөл</label>
                <textarea
                    className={cn(inputCls, 'resize-none min-h-[72px]')}
                    placeholder="Жишээ: Урьдчилгаа 30%, үлдэгдлийг ашиглалтад орох хүртэл хуваан төлнө. Бэлнээр авбал м² тутамд хөнгөлөлттэй."
                    value={getString(data, 'payment_terms')}
                    onChange={(e) => setField('payment_terms', e.target.value || undefined)}
                />
            </div>

            <div>
                <label className={labelCls}>Зээл / ипотекийн түнш банк</label>
                <input
                    type="text"
                    className={inputCls}
                    placeholder="Хаан банк, Голомт банк, ХХБ..."
                    value={getString(data, 'financing_partners')}
                    onChange={(e) => setField('financing_partners', e.target.value || undefined)}
                />
            </div>

            <div>
                <label className={labelCls}>Бартер</label>
                <div className="grid grid-cols-2 gap-3 max-w-[360px]">
                    {(
                        [
                            { value: true, label: 'Авч үзнэ' },
                            { value: false, label: 'Авахгүй' },
                        ] as const
                    ).map((o) => (
                        <button
                            key={String(o.value)}
                            type="button"
                            onClick={() => setField('barter_accepted', barter === o.value ? undefined : o.value)}
                            className={cn(
                                'p-3 rounded-xl border text-left transition-all',
                                barter === o.value
                                    ? 'border-[var(--border-accent)] bg-[color-mix(in_oklab,var(--brand-indigo)_10%,transparent)]'
                                    : 'border-white/[0.08] bg-white/[0.02] hover:border-white/[0.15] hover:bg-white/[0.04]',
                            )}
                        >
                            <p className="text-[12.5px] font-semibold text-foreground tracking-[-0.01em]">
                                {o.label}
                            </p>
                        </button>
                    ))}
                </div>
            </div>

            <div>
                <label className={labelCls}>Үзлэг / загварын байр</label>
                <textarea
                    className={cn(inputCls, 'resize-none min-h-[60px]')}
                    placeholder="Жишээ: Загварын байр өдөр бүр 10:00–19:00 нээлттэй. Урьдчилан цаг авч ирнэ."
                    value={getString(data, 'viewing_policy')}
                    onChange={(e) => setField('viewing_policy', e.target.value || undefined)}
                />
            </div>

            <ChipArrayInput
                label="Сонирхогчоос асуух асуултууд"
                items={getStringArray(data, 'lead_qualification_questions')}
                onChange={(next) => setField('lead_qualification_questions', next)}
                placeholder="Жишээ: Хэдэн өрөө сонирхож байна вэ?"
                helpText="AI эдгээрийг заавал асууж, хариуг сонирхогчийн шаардлага болгон хадгална."
            />
        </div>
    );
}
