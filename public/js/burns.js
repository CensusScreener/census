// New burns appear while one looks.
import { $, note, on } from './site.js'
on('burn', b => note(`A burn just arrived, for ${b.for === 'page' ? 'a page' : 'a ' + b.for}.`, $('#burnrows') || !location.search ? { name: 'Show', run: () => { location.href = '/burns' } } : undefined))
