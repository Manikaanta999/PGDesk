import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findSeoLocationBySlug,
  getSeoLocationsByRegion,
  SEO_LOCATIONS,
} from './seoLocations.ts';

test('SEO_LOCATIONS covers Andhra Pradesh college belts first, Telangana second, and pan-India hubs cleanly', () => {
  assert.ok(SEO_LOCATIONS.length >= 20);
  const slugs = new Set<string>();
  for (const loc of SEO_LOCATIONS) {
    assert.match(loc.slug, /^[a-z0-9-]+$/);
    assert.equal(slugs.has(loc.slug), false, `Duplicate SEO slug: ${loc.slug}`);
    slugs.add(loc.slug);
    assert.ok(loc.famousAreas.length >= 4, `${loc.city} must list famous college/PG areas`);
    assert.ok(loc.collegesAndHubs.length >= 2, `${loc.city} must list colleges or hubs`);
    assert.ok(loc.metaTitle.length > 20 && loc.metaDescription.length > 60);
  }

  const guntur = findSeoLocationBySlug('guntur');
  const vijayawada = findSeoLocationBySlug('vijayawada');
  assert.ok(guntur && guntur.state === 'Andhra Pradesh' && guntur.priority === 1);
  assert.ok(guntur.famousAreas.includes('Brodipet'));
  assert.ok(guntur.famousAreas.includes('Arundelpet'));
  assert.ok(vijayawada && vijayawada.state === 'Andhra Pradesh' && vijayawada.priority === 1);
  assert.ok(vijayawada.famousAreas.includes('Benz Circle'));

  const groups = getSeoLocationsByRegion();
  assert.equal(groups[0]?.region, 'Andhra Pradesh');
  assert.equal(groups[1]?.region, 'Telangana');
  assert.equal(findSeoLocationBySlug('nonexistent-city'), null);
});
