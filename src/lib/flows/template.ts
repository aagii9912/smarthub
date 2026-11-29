/**
 * Шинэ урсгалын эхлэл загвар — үл хөдлөхийн борлуулалтын цэс.
 *
 * Хоосон canvas-аас эхлэхэд "юу хийж болох вэ" гэдэг нь харагддаггүй. Энэ загвар
 * нь зангилааны бүх төрлийг (товчтой мессеж, утас асуух, менежер, AI) болон
 * товчны «хадгалах» боломжийг нэг дор үзүүлнэ: "2 өрөө", "Зээлээр" дарахад
 * сонирхогчийн шаардлага шууд бүртгэгдэж, тайлангийн "эрэлт" хэсэгт орно.
 */

import type { FlowGraph } from './types';

export function starterFlowGraph(): FlowGraph {
    return {
        nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 110 }, data: {} },
            {
                id: 'menu',
                type: 'message',
                position: { x: 190, y: 40 },
                data: {
                    text: 'Сайн байна уу! 👋 Танд юугаар туслах вэ?',
                    buttons: [
                        { id: 'm1', label: 'Байр сонирхох', save: { field: 'purpose', value: 'buy' } },
                        { id: 'm2', label: 'Үнэ / төлбөр' },
                        { id: 'm3', label: 'Менежертэй ярих' },
                    ],
                },
            },
            {
                id: 'rooms',
                type: 'message',
                position: { x: 490, y: -90 },
                data: {
                    text: 'Хэдэн өрөө сонирхож байна вэ?',
                    buttons: [
                        { id: 'r1', label: '1 өрөө', save: { field: 'rooms', value: '1' } },
                        { id: 'r2', label: '2 өрөө', save: { field: 'rooms', value: '2' } },
                        { id: 'r3', label: '3+ өрөө', save: { field: 'rooms', value: '3' } },
                    ],
                },
            },
            {
                id: 'pay',
                type: 'message',
                position: { x: 790, y: -90 },
                data: {
                    text: 'Төлбөрөө ямар хэлбэрээр хийх вэ?',
                    buttons: [
                        { id: 'p1', label: 'Бэлнээр', save: { field: 'payment_method', value: 'cash' } },
                        { id: 'p2', label: 'Зээлээр', save: { field: 'payment_method', value: 'mortgage' } },
                        { id: 'p3', label: 'Хуваан төлөх', save: { field: 'payment_method', value: 'installment' } },
                    ],
                },
            },
            {
                id: 'phone',
                type: 'ask_phone',
                position: { x: 1090, y: 150 },
                data: { text: 'Танд тохирох байруудыг манай менежер илгээнэ. Утасны дугаараа үлдээнэ үү 📱' },
            },
            {
                id: 'done',
                type: 'handoff',
                position: { x: 1390, y: 150 },
                data: { text: 'Баярлалаа! Манай менежер тантай удахгүй холбогдоно. 🙌' },
            },
            {
                id: 'ask',
                type: 'ai',
                position: { x: 490, y: 250 },
                data: { text: 'Аль байрны талаар асуух вэ? Асуултаа бичээрэй 🙂' },
            },
        ],
        edges: [
            { id: 'e-start', source: 'start', sourceHandle: null, target: 'menu' },
            { id: 'e-m1', source: 'menu', sourceHandle: 'm1', target: 'rooms' },
            { id: 'e-m2', source: 'menu', sourceHandle: 'm2', target: 'ask' },
            { id: 'e-m3', source: 'menu', sourceHandle: 'm3', target: 'phone' },
            { id: 'e-r1', source: 'rooms', sourceHandle: 'r1', target: 'pay' },
            { id: 'e-r2', source: 'rooms', sourceHandle: 'r2', target: 'pay' },
            { id: 'e-r3', source: 'rooms', sourceHandle: 'r3', target: 'pay' },
            { id: 'e-p1', source: 'pay', sourceHandle: 'p1', target: 'phone' },
            { id: 'e-p2', source: 'pay', sourceHandle: 'p2', target: 'phone' },
            { id: 'e-p3', source: 'pay', sourceHandle: 'p3', target: 'phone' },
            { id: 'e-phone', source: 'phone', sourceHandle: null, target: 'done' },
        ],
    };
}

/** Хоосон урсгал: зөвхөн «Эхлэл». */
export function emptyFlowGraph(): FlowGraph {
    return { nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 120 }, data: {} }], edges: [] };
}
