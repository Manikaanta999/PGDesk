import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  buildFestivalGroupWhatsappUrl,
  FESTIVALS,
  getFestivalDismissKey,
  getIstDateParts,
  resolveActiveFestival,
} from './festivals.ts';
import { FestivalAmbientLayer } from '../components/common/FestivalAmbientLayer.tsx';
import { FestivalWishBanner } from '../components/common/FestivalWishBanner.tsx';
import { LanguageProvider } from '../context/LanguageContext.tsx';

test('IST date resolution resolves fixed annual festivals correctly across UTC/IST boundaries', () => {
  // 2027-01-02T18:29:00Z is 2027-01-02T23:59:00+05:30 (Peak New Year window)
  const nyLate = resolveActiveFestival({ now: new Date('2027-01-02T18:29:00.000Z') });
  assert.equal(nyLate?.id, 'new_year');
  assert.equal(nyLate?.year, 2027);
  assert.equal(nyLate?.isPeakDay, true);
  assert.match(nyLate?.resolvedWishOwnerEn ?? '', /Steady occupancy and on-time collections in 2027/);
  assert.match(nyLate?.resolvedWishOwnerTe ?? '', /2027లో నిరంతర ఆక్యుపెన్సీ మరియు సమయానికి అద్దె వసూళ్లు/);
  assert.match(nyLate?.resolvedWishStudentEn ?? '', /comfortable stay and clear rent records/);

  // 2027-01-03T06:00:00Z is trailing day of New Year window
  const nyTrailing = resolveActiveFestival({ now: new Date('2027-01-03T06:00:00.000Z') });
  assert.equal(nyTrailing?.id, 'new_year');
  assert.equal(nyTrailing?.isPeakDay, false);
  assert.equal(nyTrailing?.quietLabelEn, '2027 · New Year');

  // 2027-01-04T06:00:00Z is outside festival window
  const jan4 = resolveActiveFestival({ now: new Date('2027-01-04T06:00:00.000Z') });
  assert.equal(jan4, null);

  assert.equal(
    resolveActiveFestival({ now: new Date('2027-01-14T06:00:00.000Z') })?.id,
    'sankranti'
  );
  assert.equal(
    resolveActiveFestival({ now: new Date('2027-01-26T06:00:00.000Z') })?.id,
    'republic_day'
  );
  assert.equal(
    resolveActiveFestival({ now: new Date('2027-08-15T06:00:00.000Z') })?.id,
    'independence_day'
  );
  assert.equal(
    resolveActiveFestival({ now: new Date('2027-12-25T06:00:00.000Z') })?.id,
    'christmas'
  );
});

test('Movable & lunar Indian festivals resolve accurately across 2026, 2027, and 2028', () => {
  const cases: Array<[string, string]> = [
    ['2026-02-15T06:00:00.000Z', 'maha_shivaratri'],
    ['2026-03-04T06:00:00.000Z', 'holi'],
    ['2026-03-19T06:00:00.000Z', 'ugadi'],
    ['2026-03-21T06:00:00.000Z', 'ramzan_eid'],
    ['2026-03-26T06:00:00.000Z', 'rama_navami'],
    ['2026-05-28T06:00:00.000Z', 'bakrid'],
    ['2026-08-28T06:00:00.000Z', 'raksha_bandhan'],
    ['2026-09-14T06:00:00.000Z', 'ganesh_chaturthi'],
    ['2026-10-20T06:00:00.000Z', 'dussehra'],
    ['2026-11-08T06:00:00.000Z', 'diwali'],
    ['2027-03-06T06:00:00.000Z', 'maha_shivaratri'],
    ['2027-03-10T06:00:00.000Z', 'ramzan_eid'],
    ['2027-03-22T06:00:00.000Z', 'holi'],
    ['2027-04-07T06:00:00.000Z', 'ugadi'],
    ['2027-04-15T06:00:00.000Z', 'rama_navami'],
    ['2027-05-17T06:00:00.000Z', 'bakrid'],
    ['2027-08-17T06:00:00.000Z', 'raksha_bandhan'],
    ['2027-09-04T06:00:00.000Z', 'ganesh_chaturthi'],
    ['2027-10-09T06:00:00.000Z', 'dussehra'],
    ['2027-10-29T06:00:00.000Z', 'diwali'],
    ['2028-02-23T06:00:00.000Z', 'maha_shivaratri'],
    ['2028-02-26T06:00:00.000Z', 'ramzan_eid'],
    ['2028-03-11T06:00:00.000Z', 'holi'],
    ['2028-03-27T06:00:00.000Z', 'ugadi'],
    ['2028-04-03T06:00:00.000Z', 'rama_navami'],
    ['2028-05-05T06:00:00.000Z', 'bakrid'],
    ['2028-08-05T06:00:00.000Z', 'raksha_bandhan'],
    ['2028-08-23T06:00:00.000Z', 'ganesh_chaturthi'],
    ['2028-09-27T06:00:00.000Z', 'dussehra'],
    ['2028-10-17T06:00:00.000Z', 'diwali'],
  ];

  for (const [iso, expectedId] of cases) {
    const resolved = resolveActiveFestival({ now: new Date(iso) });
    assert.equal(resolved?.id, expectedId, `Expected ${iso} -> ${expectedId}`);
  }
});

test('?previewFestival=<id> activates only when allowPreview is true and formats WhatsApp wish URLs cleanly', () => {
  const offDate = new Date('2027-06-15T06:00:00.000Z');
  assert.equal(
    resolveActiveFestival({ now: offDate, search: '?previewFestival=diwali', allowPreview: false }),
    null
  );

  const previewed = resolveActiveFestival({
    now: offDate,
    search: '?previewFestival=diwali',
    allowPreview: true,
  });
  assert.equal(previewed?.id, 'diwali');
  assert.equal(previewed?.isPreview, true);

  assert.ok(previewed);
  const waEn = buildFestivalGroupWhatsappUrl({
    festival: previewed,
    hostelName: 'Sri Sai Boys Hostel',
    language: 'en',
  });
  assert.ok(waEn.startsWith('https://wa.me/?text='));
  assert.match(decodeURIComponent(waEn), /Sri Sai Boys Hostel/);
  assert.match(decodeURIComponent(waEn), /Diwali/);

  const waTe = buildFestivalGroupWhatsappUrl({
    festival: previewed,
    hostelName: 'Sri Sai Boys Hostel',
    language: 'te',
  });
  assert.match(decodeURIComponent(waTe), /దీపావళి/);

  assert.equal(getFestivalDismissKey('diwali', 2027), 'dismissed_festival_diwali_2027');
  assert.equal(getIstDateParts(new Date('2027-01-02T18:29:00.000Z')).dayOfMonth, 2);
  assert.ok(FESTIVALS.length >= 15);
});

test('FestivalAmbientLayer and FestivalWishBanner render cleanly across every festival in React SSR', () => {
  for (const fest of FESTIVALS) {
    const url = `/?previewFestival=${fest.id}`;
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: [url] },
        React.createElement(
          LanguageProvider,
          null,
          React.createElement(FestivalAmbientLayer),
          React.createElement(FestivalWishBanner, {
            variant: 'owner',
            hostelName: 'Sri Sai Boys Hostel',
          })
        )
      )
    );
    assert.ok(typeof html === 'string');
  }
});
