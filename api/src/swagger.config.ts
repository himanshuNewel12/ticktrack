import { DocumentBuilder } from '@nestjs/swagger';

export function buildSwaggerConfig() {
  return new DocumentBuilder()
    .setTitle('Planner Mobile Application API')
    .setDescription('API used by the TickTrack mobile application. Shares the database with the main backend.')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
}
