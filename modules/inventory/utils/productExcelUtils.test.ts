import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  RONGTA_PLU_COLUMNS,
  buildRongtaScalePluRows,
} from './productExcelUtils';

describe('Rongta RLS-1100C PLU Excel export formatter', () => {
  it('exports the exact 18 columns starting with Name for From Excel Input PLU ($A)', () => {
    expect([...RONGTA_PLU_COLUMNS]).toEqual([
      'Name',
      'LFCode',
      'Code',
      'Barcode Type',
      'Unit Price',
      'Unit Weight',
      'Unit Amount',
      'Department',
      'PT Weight',
      'Shelf Time',
      'Pack Type',
      'Tare',
      'Error(%)',
      'Message1',
      'Message2',
      'Label',
      'Discount/Table',
      'Hotkey',
    ]);
  });

  it('maps scale items with numeric Unit Weight/Pack Type codes, Barcode Type 2, Department from scale_prefix (default 20), and Name in column A', () => {
    const rows = buildRongtaScalePluRows([
      {
        name: 'جبنة رومي قديمة',
        plu_number: 153,
        sku: 'SKU-999',
        sales_price: 320.5,
        unit: 'kg',
        scale_prefix: '20P',
      },
      {
        name: 'فلفل أسود حصى',
        plu_number: null,
        sku: 'AB-42',
        sales_price: 450,
        unit: 'جرام',
        scale_prefix: '24',
      },
      {
        name: 'لحم مفروم بلدي',
        plu_number: 0,
        sku: '',
        sales_price: 390.126,
        unit: 'piece',
      },
    ]);

    expect(rows).toEqual([
      {
        'Name': 'جبنة رومي قديمة',
        'LFCode': 153,
        'Code': '00153',
        'Barcode Type': 2,
        'Unit Price': 320.5,
        'Unit Weight': 4,
        'Unit Amount': 0,
        'Department': 20,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 0,
        'Tare': 0,
        'Error(%)': 0,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Hotkey': 0,
      },
      {
        'Name': 'فلفل أسود حصى',
        'LFCode': 42,
        'Code': '00042',
        'Barcode Type': 2,
        'Unit Price': 450,
        'Unit Weight': 1,
        'Unit Amount': 0,
        'Department': 24,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 0,
        'Tare': 0,
        'Error(%)': 0,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Hotkey': 0,
      },
      {
        'Name': 'لحم مفروم بلدي',
        'LFCode': 3,
        'Code': '00003',
        'Barcode Type': 2,
        'Unit Price': 390.13,
        'Unit Weight': 4,
        'Unit Amount': 0,
        'Department': 20,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 0,
        'Tare': 0,
        'Error(%)': 0,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Hotkey': 0,
      },
    ]);

    const ws = XLSX.utils.json_to_sheet(rows, { header: [...RONGTA_PLU_COLUMNS] });
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
    expect(aoa[0]).toEqual([...RONGTA_PLU_COLUMNS]);
    expect(aoa[1][0]).toBe('جبنة رومي قديمة');
    expect(aoa[1][1]).toBe(153);
    expect(aoa[1][2]).toBe('00153');
    expect(aoa[1][3]).toBe(2);
    expect(aoa[1][4]).toBe(320.5);
    expect(aoa[1][5]).toBe(4);
    expect(aoa[1][7]).toBe(20);
    expect(aoa[1][10]).toBe(0);
    expect(aoa[1][12]).toBe(0);
  });
});
