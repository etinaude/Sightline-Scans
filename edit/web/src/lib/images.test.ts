import { expect, test } from 'bun:test';
import { cropTo } from './images.ts';

test('a picture is cropped to a shape from its middle, by as little as does it', () => {
	expect(cropTo(1.6, 1600, 500)).toEqual([400, 0, 800, 500]);
	expect(cropTo(1.6, 800, 1000)).toEqual([0, 250, 800, 500]);
	expect(cropTo(1.6, 640, 400)).toEqual([0, 0, 640, 400]);
});
