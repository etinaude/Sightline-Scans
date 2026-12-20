// Leaflet, for the Info tab's map, with its stylesheet. Imported only where a map is shown
// (import('#lib/leaflet.ts')), so pages without one never download it.
import 'leaflet/dist/leaflet.css';

export * as L from 'leaflet';
