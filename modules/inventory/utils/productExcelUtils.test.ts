import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  RONGTA_PLU_COLUMNS,
  buildRongtaScalePluRows,
} from './productExcelUtils';

describe('Rongta RLS-1100C PLU Excel export formatter', () => {
  it('exports the exact 20 columns in the Rongta RLS-1100C PLU Manager order', () => {
    expect([...RONGTA_PLU_COLUMNS]).toEqual([
      'NUM',
      'Hotkey',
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
      'Account',
    ]);
  });

  it('maps scale items with exact Rongta defaults, padded 5-digit Code, and worksheet column headers', () => {
    const rows = buildRongtaScalePluRows([
      {
        name: 'جبنة رومي قديمة',
        plu_number: 153,
        sku: 'SKU-999',
        sales_price: 320.5,
        unit: 'kg',
      },
      {
        name: 'فلفل أسود حصى',
        plu_number: null,
        sku: 'AB-42',
        sales_price: 450,
        unit: 'جرام',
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
        'NUM': 1,
        'Hotkey': 0,
        'Name': 'جبنة رومي قديمة',
        'LFCode': 153,
        'Code': '00153',
        'Barcode Type': 0,
        'Unit Price': 320.5,
        'Unit Weight': 'kg',
        'Unit Amount': 0,
        'Department': 0,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 'Normal',
        'Tare': 0,
        'Error(%)': 5,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Account': 0,
      },
      {
        'NUM': 2,
        'Hotkey': 0,
        'Name': 'فلفل أسود حصى',
        'LFCode': 42,
        'Code': '00042',
        'Barcode Type': 0,
        'Unit Price': 450,
        'Unit Weight': 'g',
        'Unit Amount': 0,
        'Department': 0,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 'Normal',
        'Tare': 0,
        'Error(%)': 5,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Account': 0,
      },
      {
        'NUM': 3,
        'Hotkey': 0,
        'Name': 'لحم مفروم بلدي',
        'LFCode': 3,
        'Code': '00003',
        'Barcode Type': 0,
        'Unit Price': 390.13,
        'Unit Weight': 'kg',
        'Unit Amount': 0,
        'Department': 0,
        'PT Weight': 0,
        'Shelf Time': 0,
        'Pack Type': 'Normal',
        'Tare': 0,
        'Error(%)': 5,
        'Message1': 0,
        'Message2': 0,
        'Label': 0,
        'Discount/Table': 0,
        'Account': 0,
      },
    ]);

    const ws = XLSX.utils.json_to_sheet(rows, { header: [...RONGTA_PLU_COLUMNS] });
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
    expect(aoa[0]).toEqual([...RONGTA_PLU_COLUMNS]);
    expect(aoa[1][0]).toBe(1);
    expect(aoa[1][2]).toBe('جبنة رومي قديمة');
    expect(aoa[1][3]).toBe(153);
    expect(aoa[1][4]).toBe('00153');
    expect(aoa[1][12]).toBe('Normal');
    expect(aoa[1][14]).toBe(5);
  });
});
