import { parseApiKeys } from '../src/config';
import { diff, redact } from '../src/diff';

describe('diff', () => {
  it('devuelve solo los campos que cambiaron, incluidos los anidados', () => {
    const before = { nombre: 'Ana', telefono: '0991111111', direccion: { ciudad: 'Cuenca', calle: 'Bolívar' } };
    const after = { nombre: 'Ana', telefono: '0992222222', direccion: { ciudad: 'Loja', calle: 'Bolívar' } };
    expect(diff(before, after)).toEqual([
      { field: 'direccion.ciudad', from: 'Cuenca', to: 'Loja' },
      { field: 'telefono', from: '0991111111', to: '0992222222' },
    ]);
  });

  it('detecta campos añadidos y eliminados', () => {
    expect(diff({ a: 1 }, { b: 2 })).toEqual([
      { field: 'a', from: 1, to: null },
      { field: 'b', from: null, to: 2 },
    ]);
  });

  it('compara los arreglos completos', () => {
    expect(diff({ tags: ['x', 'y'] }, { tags: ['x', 'y'] })).toEqual([]);
    expect(diff({ tags: ['x'] }, { tags: ['x', 'y'] })).toEqual([{ field: 'tags', from: ['x'], to: ['x', 'y'] }]);
  });

  it('oculta los valores de campos sensibles', () => {
    const changes = diff({ password: 'a', email: 'x@y.z' }, { password: 'b', email: 'x@y.z' });
    expect(redact(changes, ['password'])).toEqual([{ field: 'password', from: '[oculto]', to: '[oculto]' }]);
  });
});

describe('parseApiKeys', () => {
  it('relaciona cada clave con su aplicación e ignora entradas mal formadas', () => {
    const keys = parseApiKeys('citas-api:k1, panel-web : k2 ,mal,:sinapp');
    expect([...keys]).toEqual([
      ['k1', 'citas-api'],
      ['k2', 'panel-web'],
    ]);
  });
});
