import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { initializeData } from './application/data-setup.js';
import { getPersistence, setPersistence } from './application/persistence.js';
import { createNedbPersistence } from './infrastructure/persistence/nedb/index.js';
import membersRouter from './routes/members.js';
import studioRouter from './routes/studio.js';
import brandingRouter from './routes/branding.js';
import licenseRouter from './routes/license.js';
import classesRouter from './routes/classes.js';
import seedRouter from './routes/seed.js';
import enrollmentsRouter from './routes/enrollments.js';
import authRouter from './routes/auth.js';
import accessRouter from './routes/access.js';
import facilityRouter from './routes/facility.js';
import supportRouter from './routes/support.js';
import orientationsRouter from './routes/orientations.js';
import { processMembershipLifecycle } from './membershipLifecycle.js';

// Composition root: this module chooses the persistence adapter and registers it before startup.
// Routes, services, and jobs reach storage only through the ports in application/persistence.ts.
function createPersistence() {
  // The real data folder is the local-development default. Tests always set DATA_DIR
  // (test/helpers/setup.ts), so they can never open or rewrite it.
  /* c8 ignore next */
  const dataDir = path.resolve(process.env.DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../database/data'));
  return createNedbPersistence({ dataDir });
}

const app = express();
// Tests always set PORT to a free port; 5000 is the local-development default.
/* c8 ignore next */
const PORT = process.env.PORT || 5000;

// Middleware
const allowedOrigins = new Set(
  (process.env.UI_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, origin || false);
    return callback(new Error('Origin is not allowed by CORS'));
  },
  credentials: true
}));
app.use(express.json({ limit: '256kb' }));

// Health Check Endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    service: 'Gym Studio Management API',
    database: getPersistence().description
  });
});

// Mount Routes
app.use('/api/members', membersRouter);
app.use('/api/studio', studioRouter);
app.use('/api/branding', brandingRouter);
app.use('/api/license', licenseRouter);
app.use('/api/classes', classesRouter);
app.use('/api/seed', seedRouter);
app.use('/api/enrollments', enrollmentsRouter);
app.use('/api/auth', authRouter);
app.use('/api/access', accessRouter);
app.use('/api/facility', facilityRouter);
app.use('/api/support', supportRouter);
app.use('/api/orientations', orientationsRouter);

// 404 Handler
app.use((_req, res) => {
  res.status(404).json({ success: false, error: 'Endpoint not found' });
});

// Initialize Database & Start Server
async function startServer() {
  try {
    console.log('🚀 Initializing Document Database...');
    setPersistence(createPersistence());
    await initializeData();
    await processMembershipLifecycle();
    const lifecycleTimer = setInterval(() => {
      void processMembershipLifecycle().catch((error: unknown) => {
        console.error('Failed to process scheduled membership lifecycle changes', error);
      });
    }, 60_000);
    lifecycleTimer.unref();

    app.listen(PORT, () => {
      console.log(`\n======================================================`);
      console.log(`🏋️  Gym Studio API Server Running on port ${PORT}`);
      console.log(`📍  URL: http://localhost:${PORT}`);
      console.log(`🩺  Health: http://localhost:${PORT}/api/health`);
      console.log(`📋  Members: http://localhost:${PORT}/api/members`);
      console.log(`🏢  Studio: http://localhost:${PORT}/api/studio`);
      console.log(`======================================================\n`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
