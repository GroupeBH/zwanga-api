import { PATH_METADATA } from '@nestjs/common/constants';
import { GoogleMapsController } from '../../google-maps/google-maps.controller';
import { YandexMapsController } from '../../yandex-maps/yandex-maps.controller';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

it.each([GoogleMapsController, YandexMapsController])('requires JWT and a quota on all %p handlers', controller => {
  expect(Reflect.getMetadata(IS_PUBLIC_KEY, controller)).not.toBe(true);
  const routes = Object.getOwnPropertyNames(controller.prototype)
    .filter(k => k !== 'constructor').map(k => controller.prototype[k])
    .filter(handler => Reflect.hasMetadata(PATH_METADATA, handler));
  expect(routes.length).toBeGreaterThan(0);
  for (const route of routes) {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, route)).not.toBe(true);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', route)).toBeGreaterThan(0);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', route)).toBeLessThanOrEqual(60);
  }
});
