/** @jest-environment node */

/**
 * The order create schema (data/validators.ts) coerces `placedAt` and
 * `expectedDeliveryAt` from any date or ISO date-time, while
 * `documentUpdateSchema` (packages/core/src/modules/sales/commands/documents.ts)
 * accepted only `YYYY-MM-DD`. A caller reusing its create payload on an update
 * got `invalid_date`, and the only accepted form reset the stored time to
 * midnight (#11134). These tests pin that an update accepts both forms and
 * keeps the time it is sent.
 */

import { createContainer, asValue, InjectionMode } from 'awilix'
import { commandRegistry } from '@open-mercato/shared/lib/commands/registry'
import { SalesOrder, SalesQuote } from '../../data/entities'
import { documentUpdateSchema, type DocumentUpdateInput } from '../documents'
import { createSalesDocumentLockKyselyFixture } from './salesDocumentLockFixture'

jest.mock('@open-mercato/shared/lib/i18n/server', () => ({
  resolveTranslations: async () => ({
    locale: 'en',
    dict: {},
    t: (key: string) => key,
    translate: (key: string) => key,
  }),
}))

jest.mock('@open-mercato/shared/lib/crud/cache', () => {
  const actual = jest.requireActual('@open-mercato/shared/lib/crud/cache')
  return {
    ...actual,
    invalidateCrudCache: jest.fn(),
  }
})

const ORDER_ID = '11111111-1111-4111-8111-111111111111'
const QUOTE_ID = '44444444-4444-4444-8444-444444444444'
const ORG_ID = '22222222-2222-4222-8222-222222222222'
const TENANT_ID = '33333333-3333-4333-8333-333333333333'
const STORED_PLACED_AT = new Date('2026-11-16T14:30:00.000Z')
const STORED_EXPECTED_DELIVERY_AT = new Date('2026-11-20T09:00:00.000Z')

function makeOrder() {
  return {
    id: ORDER_ID,
    organizationId: ORG_ID,
    tenantId: TENANT_ID,
    orderNumber: 'O-1',
    status: null,
    statusEntryId: null,
    customerEntityId: null,
    customerContactId: null,
    customerSnapshot: null,
    billingAddressId: null,
    shippingAddressId: null,
    billingAddressSnapshot: null,
    shippingAddressSnapshot: null,
    currencyCode: 'USD',
    shippingMethodId: null,
    shippingMethodCode: null,
    shippingMethodSnapshot: null,
    paymentMethodId: null,
    paymentMethodCode: null,
    paymentMethodSnapshot: null,
    comments: null,
    internalNotes: null,
    placedAt: STORED_PLACED_AT as Date | null,
    expectedDeliveryAt: STORED_EXPECTED_DELIVERY_AT as Date | null,
    metadata: null,
    deletedAt: null,
  }
}

function makeQuote() {
  const {
    orderNumber: _orderNumber,
    internalNotes: _internalNotes,
    expectedDeliveryAt: _expectedDeliveryAt,
    ...rest
  } = makeOrder()
  return { ...rest, id: QUOTE_ID, quoteNumber: 'Q-1' }
}

function makeEm(document: Record<string, unknown>, entityClass: unknown = SalesOrder) {
  const em: any = {
    findOne: jest.fn(async (requested: unknown) =>
      requested === entityClass ? document : null,
    ),
    find: jest.fn(async () => []),
    create: jest.fn((_entityClass: unknown, data: unknown) => data),
    persist: jest.fn(),
    remove: jest.fn(),
    nativeDelete: jest.fn(async () => 0),
    getReference: jest.fn((_entityClass: unknown, id: string) => ({ id })),
    flush: jest.fn(async () => {}),
    begin: jest.fn(async () => {}),
    getKysely: () => createSalesDocumentLockKyselyFixture(String(document.id)),
    commit: jest.fn(async () => {}),
    rollback: jest.fn(async () => {}),
    fork: () => em,
  }
  return em
}

function makeCtx(em: unknown) {
  const container = createContainer({ injectionMode: InjectionMode.CLASSIC })
  container.register({
    em: asValue(em),
    dataEngine: asValue({ markOrmEntityChange: jest.fn() }),
  })
  return {
    container,
    auth: { tenantId: TENANT_ID, orgId: ORG_ID, sub: 'user-1' },
    selectedOrganizationId: ORG_ID,
    organizationScope: null,
    organizationIds: null,
  } as any
}

function getHandler(commandId: string) {
  const handler = commandRegistry.get<DocumentUpdateInput, unknown>(commandId)
  expect(handler).toBeTruthy()
  return handler!
}

async function updateOrder(input: Record<string, unknown>) {
  const order = makeOrder()
  await getHandler('sales.orders.update').execute(
    { id: ORDER_ID, ...input } as never,
    makeCtx(makeEm(order)),
  )
  return order
}

async function updateQuote(input: Record<string, unknown>) {
  const quote = makeQuote()
  await getHandler('sales.quotes.update').execute(
    { id: QUOTE_ID, ...input } as never,
    makeCtx(makeEm(quote, SalesQuote)),
  )
  return quote
}

describe('documentUpdateSchema — date fields', () => {
  it.each([
    ['placedAt', '2026-11-16'],
    ['placedAt', '2026-11-16T15:45:00Z'],
    ['placedAt', '2026-11-16T15:45:00.000Z'],
    ['placedAt', '2026-11-16T15:45:00+01:00'],
    ['expectedDeliveryAt', '2026-11-21'],
    ['expectedDeliveryAt', '2026-11-21T08:15:00Z'],
  ])('accepts %s as %s, the forms the create schema accepts', (field, value) => {
    const result = documentUpdateSchema.safeParse({ id: ORDER_ID, [field]: value })

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ [field]: value })
  })

  it.each(['placedAt', 'expectedDeliveryAt'])('still accepts null to clear %s', (field) => {
    const result = documentUpdateSchema.safeParse({ id: ORDER_ID, [field]: null })

    expect(result.success).toBe(true)
  })

  it.each([
    ['placedAt', 'not-a-date'],
    ['placedAt', '2026-13-45'],
    ['placedAt', '2026-11-16T25:00:00Z'],
    ['placedAt', '16/11/2026'],
    ['expectedDeliveryAt', 'tomorrow'],
  ])('rejects %s = %s with invalid_date', (field, value) => {
    const result = documentUpdateSchema.safeParse({
      id: ORDER_ID,
      customerReference: 'REF-1',
      [field]: value,
    })

    expect(result.success).toBe(false)
    const issue = result.error?.issues.find((entry) => entry.path.join('.') === field)
    expect(issue?.message).toBe('invalid_date')
  })
})

describe('sales.orders.update — date fields', () => {
  it('keeps the time of a placedAt date-time', async () => {
    const order = await updateOrder({ placedAt: '2026-11-16T15:45:00Z' })

    expect(order.placedAt?.toISOString()).toBe('2026-11-16T15:45:00.000Z')
  })

  it('converts a placedAt date-time with an offset to the same instant', async () => {
    const order = await updateOrder({ placedAt: '2026-11-16T15:45:00+01:00' })

    expect(order.placedAt?.toISOString()).toBe('2026-11-16T14:45:00.000Z')
  })

  it('still stores a date-only placedAt as UTC midnight', async () => {
    const order = await updateOrder({ placedAt: '2026-11-17' })

    expect(order.placedAt?.toISOString()).toBe('2026-11-17T00:00:00.000Z')
  })

  it('keeps the time of an expectedDeliveryAt date-time', async () => {
    const order = await updateOrder({ expectedDeliveryAt: '2026-11-21T08:15:00Z' })

    expect(order.expectedDeliveryAt?.toISOString()).toBe('2026-11-21T08:15:00.000Z')
    expect(order.placedAt).toEqual(STORED_PLACED_AT)
  })

  it('clears both dates when sent as null', async () => {
    const order = await updateOrder({ placedAt: null, expectedDeliveryAt: null })

    expect(order).toMatchObject({ placedAt: null, expectedDeliveryAt: null })
  })
})

describe('sales.quotes.update — date fields', () => {
  it('keeps the time of a placedAt date-time', async () => {
    const quote = await updateQuote({ placedAt: '2026-11-16T15:45:00Z' })

    expect(quote.placedAt?.toISOString()).toBe('2026-11-16T15:45:00.000Z')
  })
})
