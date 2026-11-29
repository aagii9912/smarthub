import { Home } from 'lucide-react';
import type { IndustryPack } from '../types';
import { pickArray, pickBoolean, pickNumber, pickString } from '../setup-helpers';

/**
 * Үл хөдлөх хөрөнгө — борлуулалтын компани, барилгын компани, зуучлалын
 * агентлагт зориулсан тусдаа багц.
 *
 * `realestate_auto`-оос салгасан шалтгаан: тэр багц автотой хамт нэг prompt,
 * нэг тохиргоо хуваалцдаг тул төсөл / хотхон, төлбөрийн нөхцөл, ипотек,
 * ашиглалтад орох хугацаа гэх мэт үл хөдлөхийн борлуулалтын гол ойлголтуудыг
 * багтаах зайгүй байсан. Хуучин дэлгүүрүүд `realestate_auto` дээрээ хэвээр.
 */

export const REALESTATE_COMPANY_TYPES = [
    { value: 'sales_company', label: 'Борлуулалтын компани' },
    { value: 'developer', label: 'Барилгын компани' },
    { value: 'agency', label: 'Зуучлалын агентлаг' },
] as const;

export const realestatePack: IndustryPack = {
    id: 'realestate',
    meta: {
        label: 'Үл хөдлөх хөрөнгө',
        description: 'Орон сууц, хаус, оффис, газар борлуулах / түрээслэх',
        icon: Home,
        productNoun: 'Зар',
        productNounSingular: 'Зар',
        hasOperations: true,
        aiTemplate: 'general',
        accentClass: 'bg-emerald-100 text-emerald-600',
    },
    archetype: 'lead',
    blocks: { commerce: false, booking: false, lead: true },
    operations: {
        title: 'Үл хөдлөхийн тохиргоо',
        subtitle: 'Борлуулалтын мэдээлэл (заавал биш)',
        fields: [
            {
                key: 'company_type',
                label: 'Компанийн төрөл',
                type: 'radio',
                options: REALESTATE_COMPANY_TYPES.map((o) => ({ ...o })),
            },
            {
                key: 'agent_count',
                label: 'Борлуулалтын менежерийн тоо',
                type: 'number',
                min: 0,
                max: 500,
                placeholder: '5',
            },
            {
                key: 'service_areas',
                label: 'Үйл ажиллагааны бүс',
                type: 'text',
                placeholder: 'ХУД, БЗД, Яармаг...',
            },
        ],
    },
    // Нэг байр бол нэг л байр: үлдэгдэл, хүргэлт байхгүй.
    catalog: { mode: 'listing' },
    ai: { defaultRole: 'hybrid', defaultCapabilities: ['lead_capture', 'information'] },
    prompt: {
        sectionLabel: 'ҮЛ ХӨДЛӨХИЙН БОРЛУУЛАЛТЫН МЭДЭЭЛЭЛ',
        renderSetup(data) {
            const lines: string[] = [];
            const companyType = pickString(data, 'company_type');
            const companyLabel = REALESTATE_COMPANY_TYPES.find((o) => o.value === companyType)?.label;
            if (companyLabel) lines.push(`• Компанийн төрөл: ${companyLabel}`);
            const agents = pickNumber(data, 'agent_count');
            if (agents !== null && agents > 0) lines.push(`• Борлуулалтын менежер: ${agents}`);
            const areas = pickArray(data, 'service_areas');
            if (areas.length > 0) lines.push(`• Үйл ажиллагааны бүс: ${areas.join(', ')}`);
            const projects = pickArray(data, 'projects');
            if (projects.length > 0) lines.push(`• Борлуулж буй төсөл / хотхон: ${projects.join(', ')}`);
            const dealTypes = pickArray(data, 'deal_types');
            if (dealTypes.length > 0) lines.push(`• Үйлчилгээ: ${dealTypes.join(', ')}`);
            const payment = pickString(data, 'payment_terms');
            if (payment) lines.push(`• Төлбөрийн нөхцөл: ${payment}`);
            const financing = pickString(data, 'financing_partners');
            if (financing) lines.push(`• Зээл / ипотекийн түнш банк: ${financing}`);
            const barter = pickBoolean(data, 'barter_accepted');
            if (barter === true) lines.push('• Бартер (байр, машин) авч үзнэ — нөхцөлийг менежер шийднэ');
            else if (barter === false) lines.push('• Бартер авахгүй');
            const viewing = pickString(data, 'viewing_policy');
            if (viewing) lines.push(`• Үзлэг / загварын байр: ${viewing}`);
            const questions = pickArray(data, 'lead_qualification_questions');
            if (questions.length > 0) {
                lines.push('• Сонирхогчоос заавал асуух асуултууд:');
                for (const q of questions) {
                    lines.push(`  - ${q}`);
                }
            }
            return lines;
        },
    },
};
