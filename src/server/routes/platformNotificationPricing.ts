import { and, desc, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import type { AuthRequest } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { notificationPricingRuleSchema } from '../notificationPricingPolicy.ts';
import { logServerError } from '../safeLogger.ts';

export function createPlatformNotificationPricingHandlers() {
  return {
    list: async (req: Request,res: Response) => {
      try {
        const rules=await db.select({id:schema.notificationPricingRules.id,organizationId:schema.notificationPricingRules.organizationId,organizationName:schema.organizations.name,provider:schema.notificationPricingRules.provider,channel:schema.notificationPricingRules.channel,messageCategory:schema.notificationPricingRules.messageCategory,fundingSource:schema.notificationPricingRules.fundingSource,unitCostPaise:schema.notificationPricingRules.unitCostPaise,customerChargePaise:schema.notificationPricingRules.customerChargePaise,includedAllowancePerMonth:schema.notificationPricingRules.includedAllowancePerMonth,freeQuotaPerBedPerMonth:schema.notificationPricingRules.freeQuotaPerBedPerMonth,overagePricingConfirmed:schema.notificationPricingRules.overagePricingConfirmed,effectiveFrom:schema.notificationPricingRules.effectiveFrom,isActive:schema.notificationPricingRules.isActive,createdAt:schema.notificationPricingRules.createdAt})
          .from(schema.notificationPricingRules).leftJoin(schema.organizations,eq(schema.notificationPricingRules.organizationId,schema.organizations.id)).orderBy(desc(schema.notificationPricingRules.effectiveFrom),desc(schema.notificationPricingRules.id)).limit(500);
        return res.json({rules:rules.map(r=>({...r,unitCostPaise:String(r.unitCostPaise),customerChargePaise:String(r.customerChargePaise)}))});
      } catch(error) { logServerError('platform.notification_pricing_list_failed',error,{req,res});return res.status(500).json({error:'Notification pricing is unavailable.'}); }
    },
    create: async (req: Request,res: Response) => {
      const parsed=notificationPricingRuleSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:parsed.error.issues[0]?.message??'Invalid notification pricing rule.'});
      const actor=(req as AuthRequest).user!;
      try {
        const result=await db.transaction(async tx=>{
          if(parsed.data.organizationId!==null){const [org]=await tx.select({id:schema.organizations.id,slug:schema.organizations.slug}).from(schema.organizations).where(eq(schema.organizations.id,parsed.data.organizationId)).limit(1);if(!org||org.slug===PLATFORM_ORG_SLUG)return null;}
          const [rule]=await tx.insert(schema.notificationPricingRules).values({...parsed.data,unitCostPaise:BigInt(parsed.data.unitCostPaise),customerChargePaise:BigInt(parsed.data.customerChargePaise),createdByUserId:actor.id,isActive:true}).returning({id:schema.notificationPricingRules.id});
          await recordAuditTx(tx as never,{organizationId:actor.organizationId,actorUserId:actor.id,actorName:actor.name,actorRole:'ADMIN',action:'NOTIFICATION_PRICING_CREATED',entityType:'NOTIFICATION_PRICING_RULE',entityId:rule.id,metadata:{organizationId:parsed.data.organizationId,provider:parsed.data.provider,channel:parsed.data.channel,messageCategory:parsed.data.messageCategory,fundingSource:parsed.data.fundingSource,unitCostPaise:parsed.data.unitCostPaise,customerChargePaise:parsed.data.customerChargePaise,effectiveFrom:parsed.data.effectiveFrom.toISOString(),reason:parsed.data.reason}});
          return rule;
        });
        return result?res.status(201).json({rule:result}):res.status(404).json({error:'Organization not found.'});
      } catch(error){logServerError('platform.notification_pricing_create_failed',error,{req,res,actorId:actor.id,organizationId:actor.organizationId});return res.status(500).json({error:'Notification pricing rule could not be created.'});}
    },
    setActive: async (req: Request,res: Response) => {
      const id=Number(req.params.ruleId);const body=z.object({isActive:z.boolean(),reason:z.string().trim().min(3).max(500)}).strict().safeParse(req.body);
      if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid pricing rule ID.'});if(!body.success)return res.status(400).json({error:'A valid status and reason are required.'});
      const actor=(req as AuthRequest).user!;
      try{const result=await db.transaction(async tx=>{const [old]=await tx.select().from(schema.notificationPricingRules).where(eq(schema.notificationPricingRules.id,id)).for('update').limit(1);if(!old)return null;const [updated]=await tx.update(schema.notificationPricingRules).set({isActive:body.data.isActive,updatedAt:new Date()}).where(eq(schema.notificationPricingRules.id,id)).returning({id:schema.notificationPricingRules.id,isActive:schema.notificationPricingRules.isActive});await recordAuditTx(tx as never,{organizationId:actor.organizationId,actorUserId:actor.id,actorName:actor.name,actorRole:'ADMIN',action:body.data.isActive?'NOTIFICATION_PRICING_ACTIVATED':'NOTIFICATION_PRICING_DEACTIVATED',entityType:'NOTIFICATION_PRICING_RULE',entityId:id,metadata:{organizationId:old.organizationId,provider:old.provider,channel:old.channel,messageCategory:old.messageCategory,reason:body.data.reason}});return updated;});return result?res.json({rule:result}):res.status(404).json({error:'Pricing rule not found.'});}catch(error){logServerError('platform.notification_pricing_status_failed',error,{req,res,actorId:actor.id,organizationId:actor.organizationId,context:{ruleId:id}});return res.status(500).json({error:'Pricing rule status could not be changed.'});}
    },
  };
}
